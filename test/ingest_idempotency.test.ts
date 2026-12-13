import { describe, it, expect, vi, beforeEach } from "vitest";
import * as embeddings from "../model/providers/embeddings";
import { EmbeddingPipeline } from "../jobs/embedding_pipeline";
import { VectorStore } from "../memory/vector_store";

const fake = { embed: vi.fn(async () => [1, 0, 0]), embedBatch: vi.fn(async (t: string[]) => t.map(() => [1, 0, 0])) };

// The wrapper picks the JSON store when DATABASE_URL is unset; keep it in memory.
function store() {
  delete process.env.DATABASE_URL;
  const s = new VectorStore(`idem_${process.pid}.json`);
  s.setDocuments([]);
  s.save = async () => {};
  (s as unknown as { store: { save: () => Promise<void> } }).store.save = async () => {};
  return s;
}

describe("ingest idempotency", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(embeddings, "getEmbeddingProvider").mockReturnValue(fake as never);
    fake.embed.mockClear();
    fake.embedBatch.mockClear();
  });

  it("a second run over the same data embeds nothing", async () => {
    const s = store();
    const items = [
      { content: "Fact one", metadata: { source: "me.json", type: "a" } },
      { content: "Fact two", metadata: { source: "me.json", type: "b" } },
    ];
    const first = new EmbeddingPipeline(s);
    await first.syncDocuments(items);
    expect(first.stats).toMatchObject({ embedded: 2, skipped: 0 });

    const second = new EmbeddingPipeline(s);
    await second.syncDocuments(items);
    expect(second.stats).toMatchObject({ embedded: 0, skipped: 2, failed: 0 });
    expect((await s.getAllDocuments()).length).toBe(2);
  });

  it("a changed item replaces its old version instead of adding one", async () => {
    const s = store();
    await new EmbeddingPipeline(s).syncDocument("Longest run: 21 km", { source: "strava", itemKey: "fact:longest_run" });
    const p = new EmbeddingPipeline(s);
    await p.syncDocument("Longest run: 28 km", { source: "strava", itemKey: "fact:longest_run" });
    expect(p.stats).toMatchObject({ embedded: 1, replaced: 1 });
    expect((await s.getAllDocuments()).map((d) => d.content)).toEqual(["Longest run: 28 km"]);
  });

  it("aggregate facts don't make a source's other rows look orphaned", async () => {
    const s = store();
    // A legacy Strava row nobody re-produces any more, plus this run's fact.
    await new EmbeddingPipeline(s).syncDocument("Old run 10 km", { source: "strava", type: "strava_activity" });
    const p = new EmbeddingPipeline(s);
    await p.syncDocument("Longest run: 28 km", { source: "strava", itemKey: "fact:longest_run" });
    expect(await p.pruneUnseenDocuments(true)).toEqual([]);
  });

  it("a file source's chunks that disappeared are pruned", async () => {
    const s = store();
    await new EmbeddingPipeline(s).syncDocuments([
      { content: "Section kept", metadata: { source: "me.json", type: "a" } },
      { content: "Section removed", metadata: { source: "me.json", type: "b" } },
    ]);
    const p = new EmbeddingPipeline(s);
    await p.syncDocuments([{ content: "Section kept", metadata: { source: "me.json", type: "a" } }]);
    expect((await p.pruneUnseenDocuments(true)).map((d) => d.content)).toEqual(["Section removed"]);
  });
});
