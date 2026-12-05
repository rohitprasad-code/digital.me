import { describe, it, expect } from "vitest";
import { compare, report } from "../eval/run";

const base = { n: 20, recall10: 0.75, correct: 0.8 };

describe("compare", () => {
  it("passes when scores stay within 5 points", () => {
    const r = compare(base, { n: 20, recall10: 0.71, correct: 0.8 });
    expect(r.pass).toBe(true);
    expect(r.checks.map((c) => c.status)).toEqual(["same", "same"]);
  });
  it("fails on a drop of more than 5 points", () => {
    const r = compare(base, { n: 20, recall10: 0.75, correct: 0.7 });
    expect(r.pass).toBe(false);
    expect(r.checks[1].status).toBe("regressed");
  });
  it("treats exactly 5 points as within tolerance", () => {
    expect(compare(base, { n: 20, recall10: 0.7, correct: 0.75 }).pass).toBe(true);
  });
  it("marks improvements without failing", () => {
    const r = compare(base, { n: 20, recall10: 0.9, correct: 0.8 });
    expect(r.pass).toBe(true);
    expect(r.checks[0].status).toBe("improved");
  });
});

describe("report", () => {
  it("suggests updating the baseline after an improvement", () => {
    const { pass, checks } = compare(base, { n: 20, recall10: 0.9, correct: 0.8 });
    const md = report("smoke", checks, pass, []);
    expect(md).toContain("passed");
    expect(md).toContain("--update-baseline");
  });
  it("lists wrong answers on failure", () => {
    const { pass, checks } = compare(base, { n: 20, recall10: 0.75, correct: 0.5 });
    const md = report("smoke", checks, pass, ["q001 wrong"]);
    expect(md).toContain("FAILED");
    expect(md).toContain("q001 wrong");
  });
});

describe("withBackoff", () => {
  it("retries until the call succeeds", async () => {
    const { withBackoff } = await import("../eval/run");
    let calls = 0;
    const r = await withBackoff(async () => {
      if (++calls < 3) throw new Error("503");
      return "ok";
    }, [0, 0, 0]);
    expect(r).toBe("ok");
    expect(calls).toBe(3);
  });
  it("gives up after the last wait", async () => {
    const { withBackoff } = await import("../eval/run");
    await expect(withBackoff(async () => { throw new Error("503"); }, [0])).rejects.toThrow("503");
  });
});
