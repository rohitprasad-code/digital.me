import { describe, it, expect } from "vitest";
import { precisionAt, recallAt, reciprocalRank } from "../eval/metrics";

// 3 gold chunks; result 2 matches gold 0, result 4 matches golds 0 and 1, result 7 matches gold 2.
const hits = [[], [0], [], [0, 1], [], [], [2], [], [], []];

describe("retrieval metrics", () => {
  it("recall counts each gold chunk once, within k", () => {
    expect(recallAt(hits, 3, 1)).toBe(0);
    expect(recallAt(hits, 3, 5)).toBeCloseTo(2 / 3);
    expect(recallAt(hits, 3, 10)).toBe(1);
  });
  it("precision is the share of relevant results in the top k", () => {
    expect(precisionAt(hits, 5)).toBeCloseTo(2 / 5);
  });
  it("reciprocal rank uses the first relevant result", () => {
    expect(reciprocalRank(hits)).toBe(0.5);
    expect(reciprocalRank([[], []])).toBe(0);
  });
});
