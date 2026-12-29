import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { clients, init } = vi.hoisted(() => {
  const clients = new Map<string, { listTools: () => Promise<{ tools: unknown[] }> }>();
  const init = vi.fn(async (servers: string[] = ["github", "strava"]) => {
    for (const s of servers) clients.set(s, { listTools: async () => ({ tools: [] }) });
  });
  return { clients, init };
});

vi.mock("../utils/mcp_client", () => ({
  McpClientManager: class {
    config = null;
    init = init;
    getClients = () => clients;
    close = async () => clients.clear();
  },
}));
vi.mock("../utils/workspace", async (original) => ({
  ...(await original<typeof import("../utils/workspace")>()),
  enabledMcpServers: () => ({ github: { command: "x" }, strava: { command: "x" } }),
}));

const get = (token?: string) =>
  new NextRequest("http://x/api/mcp", { headers: token ? { "x-admin-token": token } : {} });

describe("GET /api/mcp", () => {
  beforeEach(async () => {
    vi.stubEnv("ADMIN_TOKEN", "test-admin");
    const { reloadMcpTools } = await import("../model/registry/tools");
    await reloadMcpTools();
    init.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("shows visitors no servers and starts none", async () => {
    const { GET } = await import("../app/api/mcp/route");
    expect((await (await GET(get())).json()).servers).toEqual([]);
    expect(init).not.toHaveBeenCalled();
  });

  it("starts every server for the owner, even after a chat that needed none, and only once", async () => {
    const { initializeMcpTools } = await import("../model/registry/tools");
    await initializeMcpTools([]);
    init.mockClear();
    const { GET } = await import("../app/api/mcp/route");
    const [first] = await Promise.all([GET(get("test-admin")), GET(get("test-admin"))]);
    const { servers } = await first.json();
    expect(servers.map((s: { name: string; status: string }) => [s.name, s.status])).toEqual([["github", "Online"], ["strava", "Online"]]);
    await GET(get("test-admin"));
    expect(init).toHaveBeenCalledTimes(1);
  });
});
