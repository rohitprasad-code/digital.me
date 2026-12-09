import { describe, it, expect } from "vitest";
import { cosine, groupMean, similarityMatrix, SENTENCES, PROBES } from "../eval/embed_similarity";

describe("cosine", () => {
  it("is 1 for the same direction and ignores length", () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
  });
  it("is 0 for orthogonal vectors and -1 for opposite ones", () => {
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1);
  });
  it("is 0 for a zero vector instead of NaN", () => {
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });
});

describe("similarityMatrix and groupMean", () => {
  it("builds a symmetric matrix with 1 on the diagonal", () => {
    const m = similarityMatrix([[1, 0], [0, 1], [1, 1]]);
    expect(m[0][0]).toBeCloseTo(1);
    expect(m[0][2]).toBeCloseTo(m[2][0]);
  });
  it("averages a group without its diagonal", () => {
    const m = [[1, 0.5], [0.5, 1]];
    expect(groupMean(m, ["a", "a"], "a", "a")).toBe(0.5);
  });
});

describe("sentence set", () => {
  it("has 5 sentences per group and valid probes", () => {
    expect(SENTENCES).toHaveLength(20);
    for (const g of ["job", "run", "code", "tricky"]) expect(SENTENCES.filter((s) => s.group === g)).toHaveLength(5);
    for (const p of PROBES) expect(SENTENCES[p.a] && SENTENCES[p.b]).toBeTruthy();
  });
});
