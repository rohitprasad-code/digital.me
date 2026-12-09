import { describe, it, expect } from "vitest";
import { PREFIXES, rechunkResume, topK } from "../eval/offline_retrieval";
import { processDocument } from "../memory/data_processing";

const docs = [
  { content: "overview", metadata: { source: "resume.pdf", type: "overview" } },
  { content: "raw 1", metadata: { source: "resume.pdf", type: "document" } },
  { content: "raw 2", metadata: { source: "resume.pdf", type: "document" } },
  { content: "a run", metadata: { source: "strava" } },
];

describe("rechunkResume", () => {
  it("replaces only the resume's raw chunks and keeps everything else", () => {
    const out = rechunkResume(docs, "text", 256, () => [{ content: "new", metadata: {} }]);
    expect(out.map((d) => d.content)).toEqual(["overview", "a run", "new"]);
    expect(out[2].metadata).toMatchObject({ source: "resume.pdf", type: "document" });
  });
});

describe("topK", () => {
  it("returns the indexes of the closest vectors, best first", () => {
    expect(topK([1, 0], [[0, 1], [1, 0.1], [1, 1]], 2)).toEqual([1, 2]);
  });
});

describe("chunk size", () => {
  it("smaller maxChunkTokens gives more, smaller chunks", () => {
    const text = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ` + "Some words about work and code. ".repeat(12)).join("\n\n");
    const small = processDocument(text, "x.md", { maxChunkTokens: 256 });
    const large = processDocument(text, "x.md", { maxChunkTokens: 800 });
    expect(small.length).toBeGreaterThan(large.length);
  });
});

describe("PREFIXES", () => {
  it("uses nomic's task prefixes", () => {
    expect(PREFIXES.nomic).toEqual({ query: "search_query: ", doc: "search_document: " });
  });
});
