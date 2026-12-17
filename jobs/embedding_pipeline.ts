import crypto from "crypto";
import { VectorStore, Document } from "../memory/vector_store";
import { embeddingModelId, getEmbeddingProvider } from "../model/providers/embeddings";
import { log } from "../utils/logger";
import { withContext } from "../memory/data_processing/context_line";
import { inspectUntrusted, summarizeFindings } from "../utils/untrusted";
import { visibilityOf } from "../memory/visibility";
import { contactEntries, stripEntries } from "../model/middleware/output_filter";

/**
 * Removes the owner's contact details, invisible characters and hidden HTML
 * from text before it is embedded, and flags instruction-like text without changing it. Every
 * finding is logged and kept on the chunk as `_untrusted`.
 */
function cleanForIngest(content: string, metadata: Record<string, unknown>) {
  // The owner's phone, email and address never go into memory: a chunk can be
  // retrieved for a visitor, and the model can be talked into copying it.
  const contact = stripEntries(content, contactEntries());
  if (contact.removed) {
    log.log(`Ingest /contact: removed ${contact.removed} contact detail(s) from ${String(metadata.source ?? metadata.type ?? "unknown")}`);
    content = contact.text;
  }
  const { text, findings } = inspectUntrusted(content);
  if (findings.length === 0) return { content, metadata };
  const where = String(metadata.source ?? metadata.title ?? metadata.type ?? "unknown");
  log.log(`Ingest /untrusted: ${where}: ${summarizeFindings(findings)}`);
  const kinds = [...new Set(findings.map((f) => (f.kind === "pattern" ? f.detail : f.kind)))];
  return { content: text, metadata: { ...metadata, _untrusted: kinds.join(",") } };
}

/**
 * CONTEXTUAL_EMBEDDING=on stores every chunk with a "From Resume › Experience ›
 * ..." line in front, so embeddings, full-text search and the LLM all see it.
 * Off by default: switching it changes `_embeddedBy`, so every row re-embeds.
 */
export const contextualEmbedding = (env: Record<string, string | undefined> = process.env) =>
  /^(on|true|1|yes)$/i.test(env.CONTEXTUAL_EMBEDDING ?? "");

/** Texts per embedding call: fewer requests, fewer rate-limit hits. */
export const EMBED_BATCH = 32;

export class EmbeddingPipeline {
  private vectorStore: VectorStore;
  private currentProvider: string;
  private seenContentHashes: Set<string>;
  private allDocsCache: Document[] | null = null;
  /** What this run did: unchanged chunks skipped, new or changed ones embedded, failures, older versions replaced. */
  readonly stats = { skipped: 0, embedded: 0, failed: 0, replaced: 0 };

  constructor(vectorStore: VectorStore) {
    this.vectorStore = vectorStore;
    // The embedding model, not the chat model: rows embedded by another model
    // are in a different vector space and must be re-embedded.
    this.currentProvider = embeddingModelId() + (contextualEmbedding() ? "+ctx" : "");
    this.seenContentHashes = new Set<string>();
  }

  private async getAllDocs(): Promise<Document[]> {
    if (!this.allDocsCache) {
      // A copy: the JSON store returns its own array, so pushing new rows into
      // an alias of it stored every new document twice.
      this.allDocsCache = [...(await this.vectorStore.getAllDocuments())];
    }
    return this.allDocsCache;
  }

  /**
   * Generates a unique hash for a document's content and metadata
   */
  private generateHash(input: string, metadata: Record<string, unknown>): string {
    const dataString = input + JSON.stringify(metadata);
    return crypto.createHash("sha256").update(dataString).digest("hex");
  }

  /**
   * Syncs a single document incrementally.
   * If the content/metadata hash and the embedding provider match an existing document,
   * it skips the expensive embedding API call.
   */
  async syncDocument(
    content: string,
    metadata: Record<string, unknown> = {},
    rawSource?: string,
  ): Promise<Document | null> {
    ({ content, metadata } = cleanForIngest(content, metadata));
    if (contextualEmbedding()) content = withContext(content, metadata);
    const inputForHashing = rawSource || content;
    const contentHash = this.generateHash(inputForHashing, metadata);

    // We attach the provider, category, and hash to the metadata for tracking
    const enrichedMetadata = {
      category: metadata.category || "static",
      ...metadata,
      _contentHash: contentHash,
      _embeddedBy: this.currentProvider,
      // Stored for reading; not part of the hash, so adding it re-embeds nothing.
      visibility: visibilityOf(metadata),
    };

    // Check if we already have this exact document embedded by the current provider
    const allDocs = await this.getAllDocs();
    const existingProviderDocs = allDocs.filter((doc) => doc.metadata?._embeddedBy === this.currentProvider);

    const existingDoc = existingProviderDocs.find(
      (doc) => doc.metadata?._contentHash === contentHash,
    );

    // Regardless of whether it existed or is new, mark the hash as seen.
    this.seenContentHashes.add(contentHash);

    // Postgres getAllDocuments() doesn't select the embedding column (too large),
    // so a row with a matching hash counts as embedded unless it has an empty vector.
    if (existingDoc && (existingDoc.embedding?.length ?? 1) > 0) {
      // It's a perfect match, no need to re-embed!
      this.stats.skipped++;
      return existingDoc;
    }

    try {
      // It's new, changed, or the provider switched. Re-embed!
      const embeddingProvider = getEmbeddingProvider();
      const embedding = await embeddingProvider.embed(content);

      const newDoc = await this.vectorStore.addDocumentWithEmbedding(
        content,
        embedding,
        enrichedMetadata,
        false, // Defer save for batch ingestion
      );
      this.stats.embedded++;
      if (newDoc && this.allDocsCache) {
        this.allDocsCache.push(newDoc);
      }
      if (newDoc && metadata.itemKey) {
        await this.replaceOlderVersions(newDoc, String(metadata.itemKey));
      }
      return newDoc;
    } catch (error) {
      this.stats.failed++;
      log.error(
        "Failed to embed document",
        error instanceof Error ? error.message : "Unknown error",
      );
      return null;
    }
  }

  /**
   * Syncs many documents: unchanged ones are reused, the rest are embedded
   * EMBED_BATCH at a time and inserted in bulk. Results line up with `batch`;
   * null marks a document whose batch failed.
   */
  async syncDocuments(
    batch: { content: string; metadata: Record<string, unknown>; rawSource?: string }[]
  ): Promise<(Document | null)[]> {
    if (batch.length === 0) return [];
    batch = batch.map((b) => ({ ...b, ...cleanForIngest(b.content, b.metadata) }));
    if (contextualEmbedding()) batch = batch.map((b) => ({ ...b, content: withContext(b.content, b.metadata) }));

    const allDocs = await this.getAllDocs();
    const existingProviderDocs = allDocs.filter(
      (doc) => doc.metadata?._embeddedBy === this.currentProvider
    );

    const docsToEmbed: { content: string; enrichedMetadata: Record<string, unknown>; index: number }[] = [];
    const results: (Document | null)[] = new Array(batch.length).fill(null);

    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const inputForHashing = item.rawSource || item.content;
      const contentHash = this.generateHash(inputForHashing, item.metadata);

      const enrichedMetadata = {
        category: item.metadata.category || "static",
        ...item.metadata,
        _contentHash: contentHash,
        _embeddedBy: this.currentProvider,
        // Stored for reading; not part of the hash, so adding it re-embeds nothing.
        visibility: visibilityOf(item.metadata),
      };

      this.seenContentHashes.add(contentHash);

      const existingDoc = existingProviderDocs.find(
        (doc) => doc.metadata?._contentHash === contentHash
      );

      if (existingDoc && (existingDoc.embedding?.length ?? 1) > 0) {
        this.stats.skipped++;
        results[i] = existingDoc;
      } else {
        docsToEmbed.push({
          content: item.content,
          enrichedMetadata,
          index: i,
        });
      }
    }

    // One API call per EMBED_BATCH texts instead of one per chunk. A failed
    // batch leaves its slots null, so the caller knows exactly what's missing.
    const embeddingProvider = getEmbeddingProvider();
    for (let start = 0; start < docsToEmbed.length; start += EMBED_BATCH) {
      const slice = docsToEmbed.slice(start, start + EMBED_BATCH);
      try {
        const embeddings = embeddingProvider.embedBatch
          ? await embeddingProvider.embedBatch(slice.map((d) => d.content))
          : await Promise.all(slice.map((d) => embeddingProvider.embed(d.content)));

        const newDocs = await this.vectorStore.addDocumentsWithEmbeddings(
          slice.map((d, i) => ({ content: d.content, embedding: embeddings[i], metadata: d.enrichedMetadata })),
        );
        this.stats.embedded += slice.length;
        if (this.allDocsCache) this.allDocsCache.push(...newDocs);
        slice.forEach((d, i) => (results[d.index] = newDocs[i]));
      } catch (error) {
        this.stats.failed += slice.length;
        log.error(
          `Failed to embed batch of ${slice.length}`,
          error instanceof Error ? error.message : "Unknown error",
        );
      }
    }

    return results;
  }

  /**
   * Cleans up any old documents that are no longer actively accessed or updated.
   * This uses the natively updating `last_updated_at` column driven by the Postgres ON CONFLICT strategy.
   */
  /**
   * An `itemKey` names one real-world thing (a Strava activity, a repo, the sync
   * marker). When a changed version is stored, older rows with that key are removed,
   * so each item has exactly one row.
   */
  private async replaceOlderVersions(newDoc: Document, itemKey: string) {
    const all = await this.getAllDocs();
    const older = all.filter(
      (d) => d.id !== newDoc.id && d.metadata?.itemKey === itemKey,
    );
    if (older.length === 0) return;
    await this.vectorStore.deleteDocuments(older.map((d) => d.id));
    this.stats.replaced += older.length;
    const ids = new Set(older.map((d) => d.id));
    this.allDocsCache = all.filter((d) => !ids.has(d.id));
  }

  /**
   * True when `source` already has a complete set of rows for this exact file
   * version (`fileHash`), embedded by the current provider. Then the file can
   * be skipped without calling the LLM. "Complete" = as many rows as the
   * `fileChunks` count stored on them, so a sync that died halfway is redone.
   * The rows are marked as seen so `--prune` keeps them.
   */
  async isSourceCurrent(source: string, fileHash: string): Promise<boolean> {
    const rows = (await this.getAllDocs()).filter(
      (d) =>
        d.metadata?.source === source &&
        d.metadata?.fileHash === fileHash &&
        d.metadata?._embeddedBy === this.currentProvider,
    );
    if (
      rows.length === 0 ||
      rows.length !== Number(rows[0].metadata?.fileChunks) ||
      rows[0].metadata?.extracted === false
    ) {
      return false;
    }
    for (const d of rows) this.seenContentHashes.add(String(d.metadata?._contentHash));
    return true;
  }

  /**
   * After a changed file's new rows are stored: deletes every other row of
   * that file (older versions, rows from before versioning, a failed earlier
   * attempt), so each file is stored exactly once. `keepIds` = rows just written.
   */
  async replaceSourceVersions(source: string, keepIds: Set<string>): Promise<number> {
    const all = await this.getAllDocs();
    const older = all.filter((d) => d.metadata?.source === source && !keepIds.has(d.id));
    if (older.length === 0) return 0;
    await this.vectorStore.deleteDocuments(older.map((d) => d.id));
    const ids = new Set(older.map((d) => d.id));
    this.allDocsCache = all.filter((d) => !ids.has(d.id));
    return older.length;
  }

  /**
   * Finds documents from this run's sources whose hash was NOT produced in this run
   * (e.g. chunks left behind after a chunker change). Sources that weren't synced
   * this run (an MCP server down, a deleted file) are left alone, as are system:* docs.
   * Rows from `excludedSources` (files ingest now skips) are always orphans.
   * With dryRun=false the orphans are deleted.
   */
  async pruneUnseenDocuments(
    dryRun = true,
    excludedSources: Set<string> = new Set(),
  ): Promise<Document[]> {
    const seenSources = new Set<string>();
    const all = await this.vectorStore.getAllDocuments();
    for (const doc of all) {
      // Aggregate facts ("fact:" itemKeys) are computed from other rows, not
      // re-chunked from a file. Letting them mark "github" or "strava" as seen
      // would make every legacy row of that source look orphaned.
      if (String(doc.metadata?.itemKey ?? "").startsWith("fact:")) continue;
      if (this.seenContentHashes.has(String(doc.metadata?._contentHash))) {
        seenSources.add(String(doc.metadata?.source));
      }
    }
    const orphans = all.filter((doc) => {
      const source = String(doc.metadata?.source ?? "");
      // MCP rows are time-series snapshots (the weekly report reads them), so only
      // file sources — re-chunked from the same file every run — are pruned.
      if (excludedSources.has(source)) return true;
      if (String(doc.metadata?.itemKey ?? "").startsWith("fact:")) return false;
      return (
        !source.startsWith("system:") &&
        !source.startsWith("mcp:") &&
        seenSources.has(source) &&
        !this.seenContentHashes.has(String(doc.metadata?._contentHash))
      );
    });
    if (!dryRun && orphans.length > 0) {
      await this.vectorStore.deleteDocuments(orphans.map((d) => d.id));
    }
    log.info(
      `${dryRun ? "[dry run] Would prune" : "Pruned"} ${orphans.length} orphaned chunks.`,
    );
    return orphans;
  }

  async cleanupStaleDocuments(daysStale: number = 7): Promise<number> {
    const removedCount = await this.vectorStore.deleteStaleDocuments(daysStale);
    
    if (removedCount > 0) {
      log.info(`Cleaned up ${removedCount} stale/outdated embedded documents from Postgres.`);
    }

    return removedCount;
  }
}
