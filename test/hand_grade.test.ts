import { describe, it, expect } from "vitest";
import { agreement } from "../eval/hand_grade";

describe("agreement", () => {
  const judge = new Map([
    ["a", { id: "a", correct: true, faithful: true }],
    ["b", { id: "b", correct: false, faithful: true }],
    ["c", { id: "c", correct: true, faithful: null }],
  ]);
  it("counts matching verdicts", () => {
    const mine = [
      { id: "a", correct: true, faithful: true },
      { id: "b", correct: true, faithful: true },
    ];
    expect(agreement(mine, judge, "correct")).toEqual({ agree: 1, n: 2, rate: 0.5 });
  });
  it("skips items either side left ungraded", () => {
    const mine = [
      { id: "a", correct: null, faithful: true },
      { id: "c", correct: true, faithful: false },
      { id: "z", correct: true, faithful: true },
    ];
    expect(agreement(mine, judge, "correct")).toEqual({ agree: 1, n: 1, rate: 1 });
    expect(agreement(mine, judge, "faithful")).toEqual({ agree: 1, n: 1, rate: 1 });
  });
});
