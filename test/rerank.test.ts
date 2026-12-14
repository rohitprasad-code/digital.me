import { describe, it, expect, afterEach } from "vitest";
import { rerank, rerankCandidates } from "../memory/retrieval/rerank";

const doc = (content: string) => ({ doc: { id: content, content, metadata: {} }, score: 0 });

describe("rerank", () => {
  afterEach(() => {
    delete process.env.RERANK;
    delete process.env.RERANK_CANDIDATES;
  });

  it("reorders by the scorer and keeps the best `keep`", async () => {
    const scorer = async (_q: string, texts: string[]) => texts.map((t) => t.length);
    const out = await rerank("q", [doc("a"), doc("ccc"), doc("bb")], 2, scorer);
    expect(out.map((r) => r.doc.content)).toEqual(["ccc", "bb"]);
    expect(out[0].score).toBe(3);
  });

  it("is off unless RERANK=on", () => {
    expect(rerankCandidates(5)).toBeNull();
    process.env.RERANK = "on";
    expect(rerankCandidates(5)).toBe(30);
    process.env.RERANK_CANDIDATES = "50";
    expect(rerankCandidates(5)).toBe(50);
    expect(rerankCandidates(80)).toBe(80);
  });
});
