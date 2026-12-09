import { describe, it, expect } from "vitest";
import { processDocument } from "../memory/data_processing";

// Paragraphs of ~60 tokens each, each with a unique marker word.
const para = (i: number) => `Marker${i} starts here. ` + `Sentence about topic ${i} with some extra words. `.repeat(6);
const doc = Array.from({ length: 6 }, (_, i) => para(i)).join("\n\n");
// One long paragraph that can't fit any chunk, so it must split into sentences.
const long = Array.from({ length: 40 }, (_, i) => `Fact${i} is a sentence with several more words in it.`).join(" ");

describe("chunk overlap", () => {
  it("overlap 0 adds nothing (slice(-0) used to copy the whole previous chunk)", () => {
    const chunks = processDocument(long, "x.md", { maxChunkTokens: 100, overlapTokens: 0 });
    const total = chunks.reduce((n, c) => n + c.content.split("Fact").length - 1, 0);
    expect(total).toBe(40); // every sentence exactly once
  });

  it("overlap repeats the tail of the previous chunk when a paragraph is split", () => {
    const chunks = processDocument(long, "x.md", { maxChunkTokens: 100, overlapTokens: 20 });
    expect(chunks.length).toBeGreaterThan(1);
    const tail = chunks[0].content.slice(-30);
    expect(chunks[1].content).toContain(tail.trim().split(" ").slice(-2).join(" "));
  });
});

describe("paragraph boundaries", () => {
  it("cuts between paragraphs instead of splitting one into sentences", () => {
    const chunks = processDocument(doc, "x.md", { maxChunkTokens: 150, overlapTokens: 0 });
    for (const c of chunks) {
      // Each chunk holds whole paragraphs: every marker it has starts its paragraph.
      const markers = c.content.match(/Marker\d/g) ?? [];
      expect(markers.length).toBeGreaterThan(0);
      for (const m of markers) expect(c.content.split(m)[1].split("Marker")[0].split("topic").length - 1).toBe(6);
    }
  });

  it("adds overlap at paragraph boundaries only when boundaryOverlap is on", () => {
    const off = processDocument(doc, "x.md", { maxChunkTokens: 150, overlapTokens: 20 });
    const on = processDocument(doc, "x.md", { maxChunkTokens: 150, overlapTokens: 20, boundaryOverlap: true });
    const firstMarker = (t: string) => t.match(/Marker\d/)?.[0];
    expect(off[1].content.startsWith(firstMarker(off[1].content)!)).toBe(true);
    expect(on[1].content.startsWith("Marker")).toBe(false); // starts with the carried-over tail
  });
});
