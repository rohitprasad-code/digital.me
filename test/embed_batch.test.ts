import { describe, it, expect, vi } from "vitest";

const calls: number[] = [];
vi.mock("../model/providers/embeddings", () => ({
  embeddingModelId: () => "test:embed",
  getEmbeddingProvider: () => ({
    embed: async () => [0.1],
    embedBatch: async (texts: string[]) => {
      calls.push(texts.length);
      if (calls.length === 2) throw new Error("429");
      return texts.map(() => [0.1]);
    },
  }),
}));

import { EmbeddingPipeline, EMBED_BATCH } from "../jobs/embedding_pipeline";
import type { VectorStore } from "../memory/vector_store";

let next = 1;
const store = {
  getAllDocuments: async () => [],
  addDocumentsWithEmbeddings: async (rows: { content: string }[]) =>
    rows.map((r) => ({ id: String(next++), content: r.content, metadata: {} })),
};

describe("syncDocuments batching", () => {
  it(`sends ${EMBED_BATCH} texts per call and marks a failed batch as null`, async () => {
    const pipeline = new EmbeddingPipeline(store as unknown as VectorStore);
    const batch = Array.from({ length: 70 }, (_, i) => ({ content: `chunk ${i}`, metadata: {} }));
    const docs = await pipeline.syncDocuments(batch);

    expect(calls).toEqual([32, 32, 6]);
    expect(docs).toHaveLength(70);
    expect(docs.slice(0, 32).every(Boolean)).toBe(true);
    expect(docs.slice(32, 64).every((d) => d === null)).toBe(true);
    expect(docs[64]?.content).toBe("chunk 64");
  });
});
