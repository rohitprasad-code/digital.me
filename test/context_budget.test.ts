import { describe, it, expect } from "vitest";
import { contextBudget, fillBudget, parseBudgets, DEFAULT_BUDGETS } from "../memory/context_budget";

describe("contextBudget", () => {
  it("uses per-route defaults", () => {
    expect(contextBudget("static", {})).toBe(DEFAULT_BUDGETS.static);
    expect(contextBudget("dynamic", {})).toBe(DEFAULT_BUDGETS.dynamic);
    expect(contextBudget("system", {})).toBe(DEFAULT_BUDGETS.static);
  });
  it("lets CONTEXT_BUDGETS override per route, then all, then MAX_CONTEXT_TOKENS", () => {
    const env = { CONTEXT_BUDGETS: "static=1500,all=2000", MAX_CONTEXT_TOKENS: "900" };
    expect(contextBudget("static", env)).toBe(1500);
    expect(contextBudget("dynamic", env)).toBe(2000);
    expect(contextBudget("dynamic", { MAX_CONTEXT_TOKENS: "900" })).toBe(900);
  });
  it("ignores malformed entries", () => {
    expect(parseBudgets("static=abc,bogus=5,dynamic=-1, conversational = 800")).toEqual({ conversational: 800 });
  });
});

describe("fillBudget", () => {
  const items = [{ t: 600 }, { t: 900 }, { t: 300 }, { t: 200 }];
  it("keeps the best items that fit and skips ones too big for what's left", () => {
    const r = fillBudget(items, (i) => i.t, 1000);
    expect(r.kept.map((i) => i.t)).toEqual([600, 300]);
    expect(r).toMatchObject({ used: 900, skipped: 2 });
  });
  it("skips an oversized top item instead of returning nothing", () => {
    expect(fillBudget([{ t: 5000 }, { t: 400 }], (i) => i.t, 1000).kept).toEqual([{ t: 400 }]);
  });
});
