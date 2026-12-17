import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { VectorStore, type Document, type VectorSearchFilter } from "../memory/vector_store";
import { allowedVisibilities, canSee, defaultVisibility, serverVisibility, visibilityOf } from "../memory/visibility";
import { viewerOf } from "../utils/viewer";

describe("default visibility by source", () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ source: "mcp:strava:activities", category: "dynamic" }, "private"],
    [{ source: "strava", type: "strava_activity" }, "private"],
    [{ source: "strava", type: "strava_profile" }, "private"],
    [{ source: "strava", type: "key_fact" }, "recruiter"],
    [{ source: "me.json", type: "key_fact" }, "public"],
    [{ source: "mcp:notes:notes" }, "private"],
    [{ source: "github", type: "github_activity" }, "private"],
    [{ source: "mcp:github:repos" }, "public"],
    [{ source: "github", type: "github_repo" }, "public"],
    [{ source: "resume.pdf", type: "experience" }, "public"],
    [{ source: "resume.pdf", type: "note" }, "recruiter"],
    [{ source: "me.json", type: "preferences" }, "recruiter"],
    [{ category: "conversational" }, "recruiter"],
    [{ category: "system", source: "system:last_sync_marker" }, "private"],
    [{ source: "something-new" }, "private"],
  ];
  it.each(cases)("%j -> %s", (meta, expected) => expect(defaultVisibility(meta)).toBe(expected));

  it("an explicit visibility wins, an invalid one falls back to the default", () => {
    expect(visibilityOf({ source: "mcp:strava:activities", visibility: "public" })).toBe("public");
    expect(visibilityOf({ source: "mcp:strava:activities", visibility: "everyone" })).toBe("private");
  });

  it("orders viewers", () => {
    expect(allowedVisibilities("public")).toEqual(["public"]);
    expect(allowedVisibilities("recruiter")).toEqual(["public", "recruiter"]);
    expect(allowedVisibilities("owner")).toEqual(["public", "recruiter", "private"]);
    expect(canSee("recruiter", "private")).toBe(false);
  });

  it("keeps personal-data MCP servers private unless configured", () => {
    expect(serverVisibility("strava")).toBe("private");
    expect(serverVisibility("presence-monitor")).toBe("private");
    expect(serverVisibility("notes")).toBe("private");
    expect(serverVisibility("github")).toBe("public");
    expect(serverVisibility("strava", { visibility: "recruiter" })).toBe("recruiter");
  });
});

describe("viewerOf", () => {
  const env = { ...process.env };
  const req = (headers: Record<string, string> = {}) => new NextRequest("http://x/api/chat", { headers });
  beforeEach(() => {
    process.env.ADMIN_TOKEN = "admin-secret";
    process.env.RECRUITER_KEY = "recruiter-key";
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it("comes from credentials only", () => {
    expect(viewerOf(req())).toBe("public");
    expect(viewerOf(req({ "x-viewer-key": "wrong" }))).toBe("public");
    expect(viewerOf(req({ "x-viewer-key": "recruiter-key" }))).toBe("recruiter");
    expect(viewerOf(req({ "x-admin-token": "admin-secret" }))).toBe("owner");
  });

  it("can be lowered by a request but never raised", () => {
    expect(viewerOf(req({ "x-viewer": "owner" }))).toBe("public");
    expect(viewerOf(req({ "x-viewer": "recruiter" }))).toBe("public");
    expect(viewerOf(req({ "x-admin-token": "admin-secret", "x-viewer": "public" }))).toBe("public");
  });

  it("gives no recruiter access when no key is configured", () => {
    delete process.env.RECRUITER_KEY;
    expect(viewerOf(req({ "x-viewer-key": "" }))).toBe("public");
  });
});

describe("retrieval by viewer", () => {
  // 40 private chunks rank above everything else, then 3 recruiter, then 3 public.
  const docs: Document[] = [
    ...Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, content: "run", metadata: { source: "mcp:strava:activities" } })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `r${i}`, content: "note", metadata: { source: "resume.pdf", type: "note" } })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `p${i}`, content: "job", metadata: { source: "resume.pdf", type: "experience" } })),
  ] as Document[];
  let calls: { n: number; filter?: VectorSearchFilter }[];
  let store: VectorStore;

  beforeEach(() => {
    delete process.env.RERANK;
    calls = [];
    store = new VectorStore("ignored.json");
    (store as unknown as { store: unknown }).store = {
      search: vi.fn(async (_q: string, n: number, filter?: VectorSearchFilter) => {
        calls.push({ n, filter });
        return docs.slice(0, n).map((doc, i) => ({ doc, score: 1 - i / 100 }));
      }),
    };
  });

  const ids = (r: { doc: Document }[]) => r.map((x) => x.doc.id);

  it("a public request never retrieves a private chunk, and looks past them", async () => {
    const out = await store.search("q", 3, { viewer: "public" });
    expect(ids(out)).toEqual(["p0", "p1", "p2"]);
    expect(calls.map((c) => c.n)).toEqual([3, 12, 48]);
  });

  it("treats a search without a viewer as public", async () => {
    const out = await store.search("q", 5);
    expect(out.every((r) => visibilityOf(r.doc.metadata) === "public")).toBe(true);
  });

  it("recruiters get recruiter and public chunks, the owner gets everything", async () => {
    expect(ids(await store.search("q", 6, { viewer: "recruiter" }))).toEqual(["r0", "r1", "r2", "p0", "p1", "p2"]);
    expect(ids(await store.search("q", 3, { viewer: "owner" }))).toEqual(["s0", "s1", "s2"]);
  });

  it("does not pass the viewer to the backend as a metadata match", async () => {
    await store.search("q", 3, { viewer: "owner", category: "static" });
    expect(calls[0].filter).toEqual({ category: "static" });
  });
});

describe("owner-only routes", () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ADMIN_TOKEN = "admin-secret";
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it("refuse visitors: logged chats, reports and direct tool calls", async () => {
    const visitor = (method = "GET") => new NextRequest("http://x/api", { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify({ toolName: "strava_get_recent_activities" }) } : {}) });
    const hallucinations = await import("../app/api/hallucinations/route");
    const report = await import("../app/api/report/route");
    const mcp = await import("../app/api/mcp/route");
    expect((await hallucinations.GET(visitor())).status).toBe(403);
    expect((await report.GET(visitor())).status).toBe(403);
    expect((await report.POST(visitor("POST"))).status).toBe(403);
    expect((await mcp.POST(visitor("POST"))).status).toBe(403);
  });

  it("lists only what the viewer may see from /api/documents", async () => {
    const { VectorStore } = await import("../memory/vector_store");
    vi.spyOn(VectorStore.prototype, "load").mockResolvedValue(undefined as never);
    vi.spyOn(VectorStore.prototype, "getAllDocuments").mockResolvedValue([
      { id: "a", content: "run", metadata: { source: "mcp:strava:activities" } },
      { id: "b", content: "job", metadata: { source: "resume.pdf", type: "experience" } },
    ] as never);
    const docs = await import("../app/api/documents/route");
    const list = async (headers: Record<string, string>) =>
      (await (await docs.GET(new NextRequest("http://x/api/documents", { headers }))).json()).documents.map((d: { id: string }) => d.id);
    expect(await list({})).toEqual(["b"]);
    expect(await list({ "x-admin-token": "admin-secret" })).toEqual(["a", "b"]);
  });
});
