import { describe, it, expect } from "vitest";
import { overlapRecall, seeded, gaussian } from "../eval/ann_bench";

describe("ann_bench helpers", () => {
  it("overlapRecall counts how much of the exact top-k was found", () => {
    expect(overlapRecall([1, 2, 3, 4], [4, 9, 1, 8])).toBe(0.5);
    expect(overlapRecall([], [1])).toBe(1);
  });
  it("seeded is repeatable and gaussian is roughly standard", () => {
    expect(seeded(7)()).toBe(seeded(7)());
    const r = seeded(1);
    const xs = Array.from({ length: 20000 }, () => gaussian(r));
    const m = xs.reduce((a, b) => a + b) / xs.length;
    const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
    expect(Math.abs(m)).toBeLessThan(0.05);
    expect(Math.abs(v - 1)).toBeLessThan(0.05);
  });
});
