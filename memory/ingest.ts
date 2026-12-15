import { aggregateFacts } from "./data_processing/aggregate_facts";
import path from "path";
import fs from "fs";
import { log, logger } from "../utils/logger";
import { VectorStore } from "./vector_store/index";
import {
  initializeMcpTools,
  mcpManager,
  isInitialized,
} from "../model/registry/tools";
import {
  crawlDirectory,
  determineFileRole,
} from "./data_processing/directory_crawler";
import { EmbeddingPipeline } from "../jobs/embedding_pipeline";

import { JsonParser } from "./data_processing/parsers/json_parser";
import { PdfParser } from "./data_processing/parsers/pdf_parser";
import { TextParser } from "./data_processing/parsers/text_parser";
import { HtmlParser } from "./data_processing/parsers/html_parser";
import { transformMcpDataToNarrative } from "./data_processing/mcp_transformer";
import { isErrorResult, splitIntoItems } from "./data_processing/mcp_items";

async function ingest(options?: {
  closeMcp?: boolean;
  /** "dry" lists orphaned chunks, "apply" deletes them. Forces a full (non-incremental) sync. */
  prune?: "dry" | "apply";
}) {
  logger.log("Sync /start");
  const vectorStore = new VectorStore();

  // Load existing vectors (we DO NOT clear it anymore, so we can do incremental syncs)
  await vectorStore.load();

  let lastSyncTime = new Date(0);
  try {
    const allDocs = await vectorStore.getAllDocuments();
    // Use the newest marker (older runs left many rows; find() returned an arbitrary one).
    const syncTimeDoc = allDocs
      .filter((d) => d.metadata?.source === "system:last_sync_marker")
      .sort((a, b) =>
        String(b.metadata?.timestamp).localeCompare(String(a.metadata?.timestamp)),
      )[0];
    if (syncTimeDoc && syncTimeDoc.metadata?.timestamp) {
      lastSyncTime = new Date(syncTimeDoc.metadata.timestamp as string);
    }
  } catch (err) {
    log.warn("Could not retrieve last sync time, defaulting to epoch:", err);
  }
  if (options?.prune) {
    // Pruning needs every item re-seen, so ignore the incremental cutoff.
    lastSyncTime = new Date(0);
  }
  log.info(`Last successful sync time: ${lastSyncTime.toISOString()}`);

  const pipeline = new EmbeddingPipeline(vectorStore);

  const publicPath = path.resolve(process.cwd(), "public");
  // App config read directly by the code, not knowledge to embed.
  const CONFIG_FILES = new Set(["router_config.json"]);

  try {
    const files = await crawlDirectory(publicPath);
    for (const filePath of files) {
      if (CONFIG_FILES.has(path.basename(filePath))) continue;
      const role = determineFileRole(filePath);
      const ext = path.extname(filePath).toLowerCase();

      if (role === "pdf") {
        await PdfParser.parse(filePath, pipeline);
      } else if (role === "structured" && ext === ".json") {
        await JsonParser.parse(filePath, pipeline);
      } else if (role === "html") {
        await HtmlParser.parse(filePath, pipeline);
      } else if (
        role === "code" ||
        role === "unstructured" ||
        (role === "structured" && ext !== ".json")
      ) {
        await TextParser.parse(filePath, role, pipeline);
      } else {
        log.warn(`Skipping unknown or unsupported file format: \${filePath}`);
      }
    }
  } catch (err) {
    log.warn(
      "Could not read public directory. Might not exist or is empty.",
      err instanceof Error ? err.message : "Unknown error",
    );
  }

  if (!isInitialized) {
    await initializeMcpTools();
  }

  const clients = mcpManager.getClients();
  for (const [serverName, client] of clients.entries()) {
    try {
      logger.log(`MCP /sync: ${serverName}`);

      // Sync through resources if available, unless the server's ingest tasks
      // already cover the same content (it would be stored twice).
      const resourcesRes = mcpManager.getConfig(serverName)?.ingestResources === false
        ? { resources: [] }
        : await client.listResources().catch(() => ({ resources: [] }));
      if (resourcesRes.resources && resourcesRes.resources.length > 0) {
        for (const resource of resourcesRes.resources) {
          try {
            const readRes = await client.readResource({ uri: resource.uri });
            if (readRes.contents) {
              for (const content of readRes.contents) {
                if ("text" in content && content.text) {
                  await pipeline.syncDocument(content.text, {
                    source: `mcp:${serverName}:${resource.uri}`,
                    title: resource.name,
                  });
                }
              }
            }
          } catch (resErr) {
            log.warn(
              `Failed to read MCP resource ${resource.uri}:`,
              resErr instanceof Error ? resErr.message : String(resErr),
            );
          }
        }
      }

      // Dynamic Tool-Based Sync (fully generic)
      const configPath = path.resolve(process.cwd(), "mcp_config.json");
      if (fs.existsSync(configPath)) {
        try {
          const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          const serverConfig = config.mcpServers?.[serverName];
          if (serverConfig && Array.isArray(serverConfig.ingest)) {
            for (const task of serverConfig.ingest) {
              try {
                logger.log(`MCP /input: ${task.tool}`);
                const taskArgs = { ...task.args };
                if (
                  serverName === "strava" &&
                  (task.tool === "get_activities" ||
                    task.tool === "get_recent_activities" ||
                    task.tool === "get-recent-activities")
                ) {
                  const epochSecs = Math.floor(lastSyncTime.getTime() / 1000);
                  taskArgs.after = epochSecs;
                  logger.log(`MCP /inject: after=${epochSecs}`);
                }

                const result = await client
                  .callTool({
                    name: task.tool,
                    arguments: taskArgs,
                  })
                  .catch((callErr: unknown) => {
                    // Was silently swallowed, hiding e.g. an expired GitHub token.
                    log.warn(
                      `Tool call ${serverName}/${task.tool} failed`,
                      callErr instanceof Error ? callErr.message : String(callErr),
                    );
                    return null;
                  });

                if (
                  result &&
                  typeof result === "object" &&
                  "content" in result
                ) {
                  const contentBlocks = (result as Record<string, unknown>)
                    .content;
                  let rawText = "";
                  if (Array.isArray(contentBlocks)) {
                    rawText = (contentBlocks as Record<string, unknown>[])
                      .filter(
                        (block) =>
                          block &&
                          block.type === "text" &&
                          typeof block.text === "string",
                      )
                      .map((block) => block.text as string)
                      .join("\n");
                  }

                  if (isErrorResult(result, rawText)) {
                    log.warn(
                      `Skipping ${serverName}/${task.tool}: tool returned an error`,
                      rawText.trim().slice(0, 120),
                    );
                    continue;
                  }

                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  let content: any = rawText;
                  try {
                    content = JSON.parse(rawText);
                  } catch {
                    // Fallback to raw text string if not valid JSON
                  }

                  // Differential filtering for GitHub repositories
                  if (
                    serverName === "github" &&
                    (task.tool === "list_repositories" ||
                      task.tool === "search_repositories")
                  ) {
                    const contentRecord = content as Record<string, unknown>;
                    let repos = Array.isArray(content)
                      ? content
                      : contentRecord &&
                          Array.isArray(contentRecord.repositories)
                        ? contentRecord.repositories
                        : null;

                    if (Array.isArray(repos)) {
                      const initialCount = repos.length;
                      repos = repos.filter((repo) => {
                        const r = repo as Record<string, unknown>;
                        return (
                          r &&
                          r.updated_at &&
                          new Date(String(r.updated_at)) > lastSyncTime
                        );
                      });
                      log.info(
                        `Differential sync: Filtered GitHub repositories from ${initialCount} to ${repos.length} based on last sync.`,
                      );
                      if (repos.length === 0) {
                        log.info(
                          `No updated repositories since last sync. Skipping indexing.`,
                        );
                        continue;
                      }
                      if (Array.isArray(content)) {
                        content = repos;
                      } else {
                        contentRecord.repositories = repos;
                      }
                    }
                  }

                  // Differential check for Strava activities returned (if any)
                  if (
                    serverName === "strava" &&
                    (task.tool === "get_activities" ||
                      task.tool === "get_recent_activities" ||
                      task.tool === "get-recent-activities")
                  ) {
                    const contentRecord = content as Record<string, unknown>;
                    const activities = Array.isArray(content)
                      ? content
                      : contentRecord && Array.isArray(contentRecord.activities)
                        ? contentRecord.activities
                        : null;

                    if (Array.isArray(activities) && activities.length === 0) {
                      log.info(
                        `No new Strava activities since last sync. Skipping indexing.`,
                      );
                      continue;
                    }
                  }

                  const source = `mcp:${serverName}:${task.source}`;
                  const mcpCategory =
                    task.category ??
                    (serverName === "strava" ? "dynamic" : "static");

                  // Lists become one document per item (one activity, one repo),
                  // each with a stable itemKey so re-syncs replace instead of pile up.
                  const items = splitIntoItems(content, serverName, task.tool, task);
                  if (items) {
                    for (const item of items) {
                      await pipeline.syncDocument(item.text, {
                        source,
                        category: mcpCategory,
                        title: task.title || `${serverName} ${task.tool}`,
                        rawData: item.rawData,
                        itemKey: `${source}:${item.key}`,
                        ...(item.occurredAt && { occurredAt: item.occurredAt }),
                      });
                    }
                    logger.log(`MCP /output: ${items.length} items`);
                    continue;
                  }

                  let occurredAt = new Date();
                  try {
                    const parsedContent = content;
                    if (parsedContent) {
                      let items: Record<string, unknown>[] = [];
                      if (Array.isArray(parsedContent)) {
                        items = parsedContent as Record<string, unknown>[];
                      } else if (
                        typeof parsedContent === "object" &&
                        parsedContent !== null
                      ) {
                        const rec = parsedContent as Record<string, unknown>;
                        items = (
                          Array.isArray(rec.repositories)
                            ? rec.repositories
                            : Array.isArray(rec.activities)
                              ? rec.activities
                              : []
                        ) as Record<string, unknown>[];
                      }

                      if (items.length > 0) {
                        let latestTime = 0;
                        for (const item of items) {
                          const dateStr = (item.start_date ||
                            item.updated_at ||
                            item.created_at ||
                            item.date) as string | undefined;
                          if (dateStr) {
                            const t = new Date(dateStr).getTime();
                            if (t > latestTime) {
                              latestTime = t;
                            }
                          }
                        }
                        if (latestTime > 0) {
                          occurredAt = new Date(latestTime);
                        }
                      } else if (
                        typeof parsedContent === "object" &&
                        parsedContent !== null
                      ) {
                        const rec = parsedContent as Record<string, unknown>;
                        const dateStr = (rec.start_date ||
                          rec.updated_at ||
                          rec.created_at ||
                          rec.date) as string | undefined;
                        if (dateStr) {
                          occurredAt = new Date(dateStr);
                        }
                      }
                    }
                  } catch {
                    // Fallback to current time
                  }

                  const { contentText, rawData } = transformMcpDataToNarrative(
                    content,
                    serverName,
                    task.tool,
                    task,
                  );
                  await pipeline.syncDocument(contentText, {
                    source,
                    category: mcpCategory,
                    title: task.title || `${serverName} ${task.tool}`,
                    rawData,
                    occurredAt: occurredAt.toISOString(),
                  });
                  logger.log("MCP /output: success");
                }
              } catch (taskErr) {
                log.warn(
                  `Failed to run ingest tool "${task.tool}" for ${serverName}`,
                  taskErr,
                );
              }
            }
          }
        } catch (configErr) {
          log.error(
            `Failed to parse mcp_config.json for dynamic ingestion:`,
            configErr instanceof Error ? configErr.message : String(configErr),
          );
        }
      }
    } catch (err) {
      log.error(
        `Failed to ingest from MCP server: ${serverName}`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // Counts and maximums across many chunks ("how many repos", "longest
  // run") that no single chunk holds. Before pruning, so they count as seen.
  try {
    for (const fact of aggregateFacts(await vectorStore.getAllDocuments())) {
      await pipeline.syncDocument(fact.text, { ...fact.metadata, itemKey: fact.itemKey });
    }
  } catch (err) {
    log.error("Failed to sync aggregate facts", err instanceof Error ? err.message : String(err));
  }

  let pruned = 0;
  // Final step: remove chunks this full run no longer produces (e.g. after a chunker change)
  if (options?.prune) {
    const orphans = await pipeline.pruneUnseenDocuments(
      options.prune === "dry",
      CONFIG_FILES,
    );
    const bySource: Record<string, number> = {};
    for (const d of orphans) {
      const src = String(d.metadata?.source);
      bySource[src] = (bySource[src] ?? 0) + 1;
    }
    console.table(bySource);
    if (options.prune === "apply") pruned = orphans.length;
  }

  // Save system sync marker for future differential runs
  try {
    // itemKey keeps exactly one marker row: each sync replaces the previous one.
    await pipeline.syncDocument("Last sync marker.", {
      source: "system:last_sync_marker",
      itemKey: "system:last_sync_marker",
      category: "system",
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    log.error("Failed to write system sync marker", err);
  }

  // Idempotency check: a second run over unchanged data should embed ~0
  // (only the sync marker, whose timestamp changes every run).
  const { skipped, embedded, failed, replaced } = pipeline.stats;
  log.info(`Sync /counts: skipped=${skipped} embedded=${embedded} failed=${failed} replaced=${replaced} pruned=${pruned}`);

  try {
    log.info("Saving vector store...");
    await vectorStore.save();
  } catch (err) {
    log.error(
      "Failed to save vector store",
      err instanceof Error ? err.message : String(err),
    );
  }

  try {
    if (options?.closeMcp) {
      await mcpManager.close();
    }
  } catch (err) {
    log.error(
      "Failed to close MCP manager gracefully",
      err instanceof Error ? err.message : String(err),
    );
  }

  logger.log("Sync /output");
}

export { ingest };

if (require.main === module) {
  ingest({ closeMcp: true }).catch(async (err) => {
    log.error(
      "Ingestion failed",
      err instanceof Error ? err.message : "Unknown error",
    );
    process.exit(1);
  });
}
