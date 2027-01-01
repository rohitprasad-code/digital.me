import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

const servers = vi.hoisted(() => ({ current: {} as Record<string, { command: string; args: string[]; allowedTools?: string[] }> }));
vi.mock("../utils/workspace", async (original) => ({
  ...(await original<typeof import("../utils/workspace")>()),
  getMcpFile: () => ({ mcpServers: servers.current }),
  enabledMcpServers: () => servers.current,
}));

import { McpClientManager } from "../utils/mcp_client";
import { TOOL_MAP, initializeMcpTools, mcpManager, reloadMcpTools } from "../model/registry/tools";

const fixture = path.join(__dirname, "fixtures", "mcp_server.mjs");
const server = (...args: string[]) => ({ command: process.execPath, args: [fixture, ...args], allowedTools: ["pid"] });
const limits = { chatWaitMs: 300, connectMs: 10_000, retryAfterMs: 60_000 };
const text = (r: unknown) => ((Array.isArray(r) ? r : (r as { content: unknown[] }).content)[0] as { text: string }).text;
const gone = (m: McpClientManager, name: string) => vi.waitFor(() => expect(m.getClients().has(name)).toBe(false), { timeout: 5000 });

describe("MCP connections", () => {
  let m: McpClientManager;
  afterEach(async () => {
    await m?.close();
    await reloadMcpTools();
  });

  it("drops a server that exits and starts it again on the next use", async () => {
    servers.current = { a: server("ok") };
    m = new McpClientManager(limits);
    await m.init();
    const first = text(await m.getClients().get("a")!.callTool({ name: "pid" }));
    process.kill(Number(first), "SIGKILL");
    await gone(m, "a");
    const again = await m.getOrConnectClient("a");
    expect(text(await again!.callTool({ name: "pid" }))).not.toBe(first);
  }, 20_000);

  it("stops waiting for a stuck server, and only the first question waits", async () => {
    servers.current = { stuck: server("stuck") };
    m = new McpClientManager({ ...limits, connectMs: 1500 });
    const time = async () => {
      const t = performance.now();
      await m.init(["stuck"]);
      return performance.now() - t;
    };
    const first = await time();
    expect(first).toBeGreaterThan(250);
    expect(first).toBeLessThan(1200);
    expect(await time()).toBeLessThan(100); // still starting
    expect(await m.getOrConnectClient("stuck")).toBeNull();
    expect(await time()).toBeLessThan(100); // failed a moment ago
  }, 20_000);

  it("keeps a slow server starting in the background", async () => {
    servers.current = { slow: server("slow", "1000") };
    m = new McpClientManager(limits);
    await m.init(["slow"]);
    expect(m.getClients().has("slow")).toBe(false);
    await vi.waitFor(() => expect(m.getClients().has("slow")).toBe(true), { timeout: 8000 });
  }, 20_000);

  it("starts servers in parallel, and once when asked twice", async () => {
    servers.current = { a: server("slow", "1500"), b: server("slow", "1500"), c: server("slow", "1500") };
    m = new McpClientManager(limits);
    const t = performance.now();
    const [x, y] = await Promise.all([m.init().then(() => m.getClients().get("a")), m.init().then(() => m.getClients().get("a"))]);
    expect(performance.now() - t).toBeLessThan(4400);
    expect(m.getClients().size).toBe(3);
    expect(x).toBe(y);
  }, 20_000);

  it("throws away a start that finishes after close()", async () => {
    servers.current = { slow: server("slow", "500") };
    m = new McpClientManager(limits);
    const start = m.init();
    await m.close();
    await start;
    expect(m.getClients().size).toBe(0);
  }, 20_000);

  it("still refuses tools that aren't allowed after reconnecting", async () => {
    servers.current = { a: server("ok") };
    m = new McpClientManager(limits);
    await m.init();
    await m.getClients().get("a")!.close();
    const again = await m.getOrConnectClient("a");
    await expect(again!.callTool({ name: "secret" })).rejects.toThrow(/allowedTools/);
  }, 20_000);

  it("tools keep working after their server restarts, even from the old list", async () => {
    servers.current = { a: server("ok") };
    await initializeMcpTools(["a"]);
    const tool = TOOL_MAP.a_pid;
    const first = text(await tool({}));
    process.kill(Number(first), "SIGKILL");
    await gone(mcpManager, "a");
    const second = text(await tool({}));
    expect(second).not.toBe(first);
    await initializeMcpTools(["a"]);
    expect(TOOL_MAP.a_pid).not.toBe(tool);
    expect(text(await TOOL_MAP.a_pid({}))).toBe(second);
  }, 20_000);
});
