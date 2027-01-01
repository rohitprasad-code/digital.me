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

/** How long a question waits for a server to start. */
export const CHAT_WAIT_MS = 5_000;
/** How long a server may take to start at all; a first `npx` run downloads it. */
export const CONNECT_TIMEOUT_MS = 60_000;
/** After a failed start, questions skip the server for this long. */
export const RETRY_AFTER_MS = 30_000;

interface Pending {
  startedAt: number;
  client: Promise<Client | null>;
}

const wait = (ms: number) => {
  let timer: NodeJS.Timeout | undefined;
  const done = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return { done, cancel: () => clearTimeout(timer) };
};

export class McpClientManager {
  private clients: Map<string, Client> = new Map();
  private pending: Map<string, Pending> = new Map();
  private failedAt: Map<string, number> = new Map();
  /** Goes up on close(), so a start that finishes later is thrown away. */
  private generation = 0;
  public config: McpConfig | null = null;
  /** Called when a connected server goes away by itself. */
  public onDrop: ((serverName: string) => void) | null = null;

  private isCleanupRegistered = false;

  constructor(private readonly limits = { chatWaitMs: CHAT_WAIT_MS, connectMs: CONNECT_TIMEOUT_MS, retryAfterMs: RETRY_AFTER_MS }) {}

  /**
   * Connects servers in parallel. With a list (a question), it waits at most
   * CHAT_WAIT_MS and skips servers that failed a moment ago; a slow one keeps
   * starting in the background for the next question. Without a list (sync, the
   * settings page), it tries every server and waits for it.
   */
  async init(relevantServers?: string[]) {
    try {
      this.config = { ...getMcpFile(), mcpServers: enabledMcpServers() } as McpConfig;
    } catch (error) {
      log.error("Failed to read the workspace MCP settings", error instanceof Error ? error.message : String(error));
      return;
    }

    const names = Object.keys(this.config.mcpServers ?? {});
    await Promise.all(
      relevantServers
        ? names.filter((name) => relevantServers.includes(name)).map((name) => this.connectForChat(name))
        : names.map((name) => this.getOrConnectClient(name)),
    );

    if (!this.isCleanupRegistered && (this.clients.size > 0 || this.pending.size > 0)) {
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

  /** The server's client, or null if it isn't ready soon enough for an answer. */
  async connectForChat(serverName: string): Promise<Client | null> {
    const connected = this.clients.get(serverName);
    if (connected) return connected;
    const failed = this.failedAt.get(serverName);
    if (failed !== undefined && Date.now() - failed < this.limits.retryAfterMs) return null;

    const client = this.getOrConnectClient(serverName);
    // Counted from when the start began: only the first question pays for a stuck server.
    const startedAt = this.pending.get(serverName)?.startedAt ?? Date.now();
    const limit = wait(Math.max(0, startedAt + this.limits.chatWaitMs - Date.now()));
    try {
      const ready = await Promise.race([client, limit.done]);
      if (!ready && this.pending.has(serverName)) log.warn(`MCP /slow_start: ${serverName}, answering without it`);
      return ready;
    } finally {
      limit.cancel();
    }
  }

  /** The server's client, starting it if needed. Callers at the same time share one start. */
  getOrConnectClient(serverName: string): Promise<Client | null> {
    const connected = this.clients.get(serverName);
    if (connected) return Promise.resolve(connected);
    const running = this.pending.get(serverName);
    if (running) return running.client;

    const serverConfig = this.config?.mcpServers?.[serverName];
    if (!serverConfig) return Promise.resolve(null);

    const entry: Pending = { startedAt: Date.now(), client: Promise.resolve(null) };
    this.pending.set(serverName, entry);
    entry.client = this.connect(serverName, serverConfig).finally(() => {
      if (this.pending.get(serverName) === entry) this.pending.delete(serverName);
    });
    return entry.client;
  }

  private async connect(serverName: string, serverConfig: ServerConfig): Promise<Client | null> {
    const generation = this.generation;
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

      await client.connect(transport, { timeout: this.limits.connectMs });
      if (generation !== this.generation) {
        await client.close();
        return null;
      }

      // Security Guardrail: Wrap callTool to enforce allowedTools constraint at the client layer
      const originalCallTool = client.callTool.bind(client);
      client.callTool = async (params, resultSchema, options) => {
        const allowed = serverConfig.allowedTools;
        if (allowed && !allowed.includes(params.name)) {
          throw new Error(`Security Guardrail: Tool "${params.name}" is not in the allowedTools list for server "${serverName}".`);
        }
        return originalCallTool(params, resultSchema, options);
      };

      // A server that exits must not stay listed: the next use starts it again.
      client.onclose = () => {
        if (this.clients.get(serverName) !== client) return;
        this.clients.delete(serverName);
        log.warn(`MCP /dropped: ${serverName}, it reconnects on next use`);
        this.onDrop?.(serverName);
      };

      this.clients.set(serverName, client);
      this.failedAt.delete(serverName);
      log.success(`MCP /connected: ${serverName}`);
      return client;
    } catch (err) {
      if (generation === this.generation) this.failedAt.set(serverName, Date.now());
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
    this.generation++;
    const open = [...this.clients.entries()];
    this.clients.clear();
    this.pending.clear();
    this.failedAt.clear();
    await Promise.all(
      open.map(async ([name, client]) => {
        try {
          await client.close();
          log.info(`MCP /closed: ${name}`);
        } catch (err) {
          log.error(`MCP /close_failed: ${name}`, err instanceof Error ? err.message : String(err));
        }
      }),
    );
  }
}
