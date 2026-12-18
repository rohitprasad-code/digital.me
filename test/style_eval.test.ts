import { describe, expect, it } from "vitest";
import { preference, styleNote, type Pair } from "../eval/style_eval";

const pair = (tunedFirst: boolean): Pair => ({ prompt: "q", context: "", base: "b", tuned: "t", tunedFirst });

describe("style eval", () => {
  it("unblinds ratings by which side the fine-tune was shown on", () => {
    const pairs = [pair(true), pair(false), pair(true), pair(false)];
    // 1st: picked 1 = tuned; 2nd: picked 2 = tuned; 3rd: picked 2 = base; 4th: tie
    expect(preference(pairs, ["1", "2", "2", "="])).toEqual({ tuned: 2, base: 1, ties: 1, share: 0.625 });
  });

  it("builds a few-shot style note only when there are examples", () => {
    expect(styleNote([])).toBe("");
    expect(styleNote(["a", "b"])).toMatch(/<example 2>\nb\n<\/example 2>/);
  });
});
