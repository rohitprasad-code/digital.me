import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { log } from "./logger";
import { getMcpFile, enabledMcpServers } from "./workspace";

export interface IngestTask {
  tool: string;
  args?: Record<string, unknown>;
  source: string;
  title?: string;
  itemTemplate?: string;
  /** Memory category for the documents; defaults to dynamic for strava, else static. */
  category?: "static" | "dynamic";
}

export interface ServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Names of the app's environment variables this server may read (its tokens). */
  passEnv?: string[];
  /** Pass the app's whole environment. Only for a server you fully trust. */
  inheritEnv?: boolean;
  allowedTools?: string[];
  ingest?: IngestTask[];
  /** false skips syncing the server's resources when its ingest tasks cover the same data. */
  ingestResources?: boolean;
  /** Per-tool description, schema and output overrides (see model/registry/tool_overrides.ts). */
  toolOverrides?: Record<string, import("../model/registry/tool_overrides").ToolOverride>;
}

/** Variables every process needs to start (find binaries, a home and temp dir, a locale). */
export const BASE_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM", "SystemRoot", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "TEMP", "TMP"];

/**
 * The environment a server process starts with: BASE_ENV, then the names in
 * `passEnv` copied from the app's environment, then the literal `env` values.
 * `inheritEnv: true` passes everything, for a server you fully trust.
 */
export function serverEnv(config: Pick<ServerConfig, "env" | "passEnv" | "inheritEnv">, source: Record<string, string | undefined> = process.env): Record<string, string> {
  const names = config.inheritEnv ? Object.keys(source) : [...BASE_ENV, ...(config.passEnv ?? [])];
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...(config.env ?? {}) };
}

export interface McpConfig {
  mcpServers?: Record<string, ServerConfig>;
}

export class McpClientManager {
  private clients: Map<string, Client> = new Map();
  public config: McpConfig | null = null;

  private isCleanupRegistered = false;

  async init(relevantServers?: string[]) {
    try {
      this.config = { ...getMcpFile(), mcpServers: enabledMcpServers() } as McpConfig;
    } catch (error) {
      log.error("Failed to read the workspace MCP settings", error instanceof Error ? error.message : String(error));
      return;
    }

    const mcpServers = this.config?.mcpServers || {};
    const serversToConnect = relevantServers
      ? Object.keys(mcpServers).filter(name => relevantServers.includes(name))
      : Object.keys(mcpServers);

    for (const serverName of serversToConnect) {
      await this.getOrConnectClient(serverName);
    }

    if (this.clients.size > 0 && !this.isCleanupRegistered) {
      const cleanup = async () => {
        log.info("MCP /cleanup: Cleaning up MCP connections...");
        await this.close();
      };
      process.once("SIGINT", async () => {
        await cleanup();
        process.exit(0);
      });
      process.once("SIGTERM", async () => {
        await cleanup();
        process.exit(0);
      });
      this.isCleanupRegistered = true;
    }
  }

  async getOrConnectClient(serverName: string): Promise<Client | null> {
    if (this.clients.has(serverName)) {
      return this.clients.get(serverName)!;
    }

    const serverConfig = this.config?.mcpServers?.[serverName];
    if (!serverConfig) {
      return null;
    }

    try {
      log.info(`MCP /connecting: ${serverName}`);
      
      // Each server gets a minimal environment plus only the variables it
      // names, never the app's own keys (LLM keys, DATABASE_URL, ADMIN_TOKEN).
      const env = serverEnv(serverConfig);

      const transport = new StdioClientTransport({
        command: serverConfig.command,
        args: serverConfig.args,
        env,
        stderr: "ignore",
      });

      const client = new Client(
        { name: "digital-me-client", version: "1.0.0" },
        { capabilities: {} }
      );

      await client.connect(transport);

      // Security Guardrail: Wrap callTool to enforce allowedTools constraint at the client layer
      const originalCallTool = client.callTool.bind(client);
      client.callTool = async (params, options) => {
        const allowed = serverConfig.allowedTools;
        if (allowed && !allowed.includes(params.name)) {
          throw new Error(`Security Guardrail: Tool "${params.name}" is not in the allowedTools list for server "${serverName}".`);
        }
        return originalCallTool(params, options);
      };

      this.clients.set(serverName, client);
      log.success(`MCP /connected: ${serverName}`);
      return client;
    } catch (err) {
      log.error(`MCP /connection_failed: ${serverName}`, err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  getClients() {
    return this.clients;
  }

  getConfig(serverName: string): ServerConfig | undefined {
    return this.config?.mcpServers?.[serverName];
  }

  async close() {
    for (const [name, client] of this.clients.entries()) {
      try {
        await client.close();
        log.info(`MCP /closed: ${name}`);
      } catch (err) {
        log.error(`MCP /close_failed: ${name}`, err instanceof Error ? err.message : String(err));
      }
    }
    this.clients.clear();
  }
}
