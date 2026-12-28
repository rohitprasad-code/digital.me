import { describe, expect, it } from "vitest";
import { letters, summarise } from "../eval/compare_models";

describe("model comparison", () => {
  it("gives every run one letter, the same on a rerun, and varies the order", () => {
    const runs = ["base", "q4", "q8"];
    const a = letters("q001", runs);
    expect(a.map(([, r]) => r).sort()).toEqual([...runs].sort());
    expect(letters("q001", runs)).toEqual(a);
    const orders = new Set(Array.from({ length: 20 }, (_, i) => letters(`q0${i}`, runs).map(([, r]) => r).join()));
    expect(orders.size).toBeGreaterThan(2);
  });

  it("scores only questions graded for every run", () => {
    const g = (correct: boolean, faithful = true) => ({ correct, faithful });
    const s = summarise({ q1: { a: g(true), b: g(false, false) }, q2: { a: g(true) } }, ["a", "b"]);
    expect(s).toEqual([{ run: "a", n: 1, correct: 1, faithful: 1 }, { run: "b", n: 1, correct: 0, faithful: 0 }]);
  });
});
