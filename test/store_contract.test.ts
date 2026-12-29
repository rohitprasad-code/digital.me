/**
 * One behaviour contract every IVectorStore must pass. JSON always runs;
 * Postgres and Qdrant run when a LOCAL test instance is given:
 *   TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres
 *   TEST_QDRANT_URL=http://127.0.0.1:6333
 * The Postgres suite truncates its table, so it refuses any non-local URL.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import * as embeddings from "../model/providers/embeddings";
import type { IVectorStore } from "../memory/vector_store/types";

const DIMS = 768;
/** Basis-like vectors: unit spike at `i` plus a little at i+1, so rankings are predictable. */
const vec = (i: number) => {
  const v = new Array(DIMS).fill(0);
  v[i % DIMS] = 1;
  v[(i + 1) % DIMS] = 0.1;
  return v;
};
// The query text decides the query vector: "q:<n>" embeds as vec(n).
const fakeEmbedder = {
  embed: vi.fn(async (text: string) => vec(Number(/q:(\d+)/.exec(text)?.[1] ?? 0))),
  embedBatch: vi.fn(async (texts: string[]) => texts.map((t) => vec(Number(/q:(\d+)/.exec(t)?.[1] ?? 0)))),
};

const local = (url?: string) => !!url && /@(localhost|127\.0\.0\.1)[:/]|^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url);
const PG = process.env.TEST_DATABASE_URL;
const QD = process.env.TEST_QDRANT_URL;

const stores: [string, boolean, () => Promise<IVectorStore>][] = [
  ["json", true, async () => {
    const { JsonVectorStore } = await import("../memory/vector_store/provider/json");
    const s = new JsonVectorStore(`contract_${process.pid}.json`);
    s.save = async () => {}; // keep the contract in memory, no file writes
    return s as unknown as IVectorStore;
  }],
  ["postgres", local(PG), async () => {
    process.env.DATABASE_URL = PG;
    const { PostgresVectorStore } = await import("../memory/vector_store/provider/postgres");
    const s = new PostgresVectorStore();
    await s.load(); // creates extension, tables and indexes
    return s as unknown as IVectorStore;
  }],
  ["qdrant", local(QD), async () => {
    const { QdrantVectorStore } = await import("../memory/vector_store/provider/qdrant");
    return new QdrantVectorStore(QD, `contract_${process.pid}`) as unknown as IVectorStore;
  }],
];

const day = 864e5;
const docs = () => [
  { content: "Morning run in the park q:1", embedding: vec(1), metadata: { category: "dynamic", source: "strava", occurredAt: new Date(Date.now() - 2 * day).toISOString() } },
  { content: "Old long run q:2", embedding: vec(2), metadata: { category: "dynamic", source: "strava", occurredAt: new Date(Date.now() - 60 * day).toISOString() } },
  { content: "Product Engineer at TCS q:3", embedding: vec(3), metadata: { category: "static", source: "resume.pdf" } },
  { content: "Repo digital-me q:4", embedding: vec(4), metadata: { category: "dynamic", source: "github" } },
  { content: "last sync marker q:5", embedding: vec(5), metadata: { category: "system", source: "system:last_sync_marker" } },
];

async function addAll(s: IVectorStore, items = docs()) {
  if (s.addDocumentsWithEmbeddings) return s.addDocumentsWithEmbeddings(items);
  const out = [];
  for (const d of items) out.push(await s.addDocumentWithEmbedding(d.content, d.embedding, d.metadata));
  return out;
}

describe.each(stores)("%s store contract", (name, enabled, make) => {
  let store: IVectorStore;
  beforeAll(async () => {
    if (!enabled) return;
    vi.spyOn(embeddings, "getEmbeddingProvider").mockReturnValue(fakeEmbedder as never);
    // Search embeds through embedQuery, which calls the real provider directly.
    vi.spyOn(embeddings, "embedQuery").mockImplementation((text) => fakeEmbedder.embed(text));
    store = await make();
  });
  beforeEach(async () => {
    if (!enabled) return;
    if (name === "json") store.setDocuments!([]);
    else await store.clear();
    if (name === "postgres") await store.load();
  });
  afterAll(async () => {
    if (!enabled) return;
    if (name !== "json") await store.clear();
    await store.close?.();
  });

  it.skipIf(!enabled)("an empty store returns no documents and no results", async () => {
    expect(await store.getAllDocuments()).toEqual([]);
    expect(await store.search("anything q:1", 5)).toEqual([]);
  });

  it.skipIf(!enabled)("ranks the nearest chunk first and hides system chunks by default", async () => {
    await addAll(store);
    const res = await store.search("q:3", 3);
    expect(res[0].doc.content).toContain("TCS");
    const all = await store.search("q:5", 10);
    expect(all.map((r) => r.doc.metadata.category)).not.toContain("system");
  });

  it.skipIf(!enabled)("a filter with no matches returns nothing", async () => {
    await addAll(store);
    expect(await store.search("q:1", 5, { source: "nowhere" })).toEqual([]);
  });

  it.skipIf(!enabled)("source and category filters keep only matching chunks", async () => {
    await addAll(store);
    const strava = await store.search("q:3", 10, { source: "strava" });
    expect(strava.length).toBe(2);
    expect(strava.every((r) => r.doc.metadata.source === "strava")).toBe(true);
    const stat = await store.search("q:1", 10, { category: "static" });
    expect(stat.map((r) => r.doc.metadata.source)).toEqual(["resume.pdf"]);
  });

  it.skipIf(!enabled)("occurredAfter keeps only recent activities", async () => {
    await addAll(store);
    const recent = await store.search("q:1", 10, { source: "strava", occurredAfter: new Date(Date.now() - 7 * day) });
    expect(recent.map((r) => r.doc.content)).toEqual(["Morning run in the park q:1"]);
  });

  it.skipIf(!enabled)("adding the same content twice stores it once", async () => {
    await addAll(store);
    await addAll(store, docs().slice(0, 1));
    const all = await store.getAllDocuments();
    expect(all.filter((d) => d.content.startsWith("Morning run")).length).toBe(1);
    expect(all.length).toBe(5);
  });

  it.skipIf(!enabled)("deleteStaleDocuments keeps fresh documents", async () => {
    await addAll(store);
    expect(await store.deleteStaleDocuments(1)).toBe(0);
    expect((await store.getAllDocuments()).length).toBe(5);
  });

  it.skipIf(!enabled)("rejects a vector with the wrong number of dimensions", async () => {
    await addAll(store);
    await expect(
      store.addDocumentWithEmbedding("bad vector q:9", [1, 2, 3], { category: "static", source: "x" }),
    ).rejects.toThrow();
    expect((await store.getAllDocuments()).some((d) => d.content.startsWith("bad vector"))).toBe(false);
  });
});
