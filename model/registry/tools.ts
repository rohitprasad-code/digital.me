import { status, toolStatus } from "../../utils/status_events";
import { ToolDefinition, ToolParameters } from "./types";
import { McpClientManager } from "../../utils/mcp_client";
import { log } from "../../utils/logger";
import { registry } from "./unified";
import { applyOverride, clampArgs, trimToolOutput } from "./tool_overrides";

export const mcpManager = new McpClientManager();

export const allToolDefinitions: ToolDefinition[] = [];
export const TOOL_MAP: Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown>
> = {};

export const toolSchemas: Record<string, unknown>[] = [];
export let isInitialized = false;
let allServersStart: Promise<void> | null = null;

/**
 * Closes every MCP client and forgets their tools, so the next request
 * connects with the servers as they are now in the workspace settings.
 */
export async function reloadMcpTools() {
  await mcpManager.close();
  mcpManager.config = null;
  isInitialized = false;
  allServersStart = null;
  allToolDefinitions.length = 0;
  toolSchemas.length = 0;
  for (const key of Object.keys(TOOL_MAP)) delete TOOL_MAP[key];
}

/**
 * Connects every enabled server, once until the next reload. A chat starts only
 * the servers its question needs (often none) and still sets isInitialized, so
 * that flag can't tell whether the rest were ever tried.
 */
export function initializeAllMcpTools(): Promise<void> {
  return (allServersStart ??= initializeMcpTools());
}

export async function initializeMcpTools(relevantServers?: string[]) {
  const connectedClients = mcpManager.getClients();
  if (isInitialized && relevantServers && relevantServers.every(s => connectedClients.has(s))) {
    return;
  }
  try {
    await mcpManager.init(relevantServers);
    isInitialized = true;
    
    // Clear existing tools
    allToolDefinitions.length = 0;
    toolSchemas.length = 0;
    for (const key of Object.keys(TOOL_MAP)) {
      delete TOOL_MAP[key];
    }

    const clients = mcpManager.getClients();
    const config = mcpManager.config || {};
    const mcpServers = config.mcpServers || {};

    for (const [serverName, client] of clients.entries()) {
      try {
        const serverConfig = mcpServers[serverName] || {};
        const allowedTools = Array.isArray(serverConfig.allowedTools) ? serverConfig.allowedTools : null;

        // Register the MCP Client in the Unified Registry
        registry.registerMcpClient(serverName, client);

        const response = await client.listTools();
        for (const tool of response.tools) {
          // Filter tools if allowedTools list is configured
          if (allowedTools && !allowedTools.includes(tool.name)) {
            continue;
          }

          // Namespace tools to prevent name collisions and replace dashes with underscores for compatibility (e.g. with Groq tool calling)
          const namespacedName = `${serverName}_${tool.name}`.replace(/-/g, "_");
          
          if (TOOL_MAP[namespacedName]) {
            log.warn(`Skipping duplicate namespaced tool: ${namespacedName} (from tool: ${tool.name})`);
            continue;
          }
          
          const override = serverConfig.toolOverrides?.[tool.name];
          const { description, inputSchema } = applyOverride(tool as Parameters<typeof applyOverride>[0], override);

          const definition: ToolDefinition = {
            name: namespacedName,
            description,
            parameters: inputSchema as unknown as ToolParameters,
            execute: async (args) => {
              const sanitizedArgs = clampArgs((args && typeof args === "object") ? { ...args } : {}, inputSchema);
              
              // Schema-aware safe defaults backfill
              const schemaProps = (inputSchema.properties || {}) as Record<string, Record<string, unknown>>;
              for (const [key, propSchema] of Object.entries(schemaProps)) {
                if (sanitizedArgs[key] === undefined || sanitizedArgs[key] === null) {
                  if (propSchema.default !== undefined) {
                    sanitizedArgs[key] = propSchema.default;
                  } else if (tool.inputSchema?.required?.includes(key)) {
                    if (propSchema.type === "string") sanitizedArgs[key] = "";
                    else if (propSchema.type === "number" || propSchema.type === "integer") sanitizedArgs[key] = 0;
                    else if (propSchema.type === "boolean") sanitizedArgs[key] = false;
                  }
                }
              }

              status(toolStatus(serverName));
              const res = await client.callTool({
                name: tool.name,
                arguments: sanitizedArgs,
              });
              // Results go into the context: keep them small.
              const content = res.content as { type: string; text?: string }[];
              return Array.isArray(content)
                ? content.map((c) => (c.type === "text" && c.text ? { ...c, text: trimToolOutput(c.text, override?.outputFields) } : c))
                : content;
            },
          };

          allToolDefinitions.push(definition);
          TOOL_MAP[namespacedName] = definition.execute;

          // Register in the Unified Registry
          registry.registerTool(namespacedName, definition);

          toolSchemas.push({
            type: "function" as const,
            function: {
              name: namespacedName,
              description,
              parameters: inputSchema,
            },
          });
        }
      } catch (err) {
        log.error(`Failed to list tools for MCP server: ${serverName}`, err instanceof Error ? err.message : String(err));
      }
    }

    // MCP servers connect concurrently, so registration order varies between runs. Tool schemas are part of the prompt prefix: sort them by name so the same tool set always produces the same bytes (and a prefix-cache hit).
    const schemaName = (s: Record<string, unknown>) =>
      String((s.function as { name?: string } | undefined)?.name ?? "");
    toolSchemas.sort((a, b) => schemaName(a).localeCompare(schemaName(b)));
    allToolDefinitions.sort((a, b) => a.name.localeCompare(b.name));

    log.info(`MCP /registry_init: Initialized dynamic MCP tools. Total registered: ${allToolDefinitions.length}`);
  } catch (error) {
    log.error("MCP /registry_error: Failed to initialize MCP tools", error instanceof Error ? error.message : String(error));
  }
}
