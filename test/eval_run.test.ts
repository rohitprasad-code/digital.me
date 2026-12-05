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

describe("answeredByJudge", () => {
  it("matches on the provider part of the model id", async () => {
    const { answeredByJudge } = await import("../eval/run");
    expect(answeredByJudge("gemini/gemini-3.5-flash-lite", "gemini")).toBe(true);
    expect(answeredByJudge("groq/openai/gpt-oss-120b", "gemini")).toBe(false);
    expect(answeredByJudge(null, "gemini")).toBe(false);
  });
});

describe("fallbackDisabled", () => {
  it("reads LLM_FALLBACK", async () => {
    const { fallbackDisabled } = await import("../model/providers/provider");
    expect(fallbackDisabled({ LLM_FALLBACK: "off" })).toBe(true);
    expect(fallbackDisabled({ LLM_FALLBACK: "FALSE" })).toBe(true);
    expect(fallbackDisabled({})).toBe(false);
    expect(fallbackDisabled({ LLM_FALLBACK: "on" })).toBe(false);
  });
});

describe("unanswered questions", () => {
  it("treats a missing or unknown model as unanswered", async () => {
    const { answered } = await import("../eval/run");
    expect(answered("groq/openai/gpt-oss-120b")).toBe(true);
    expect(answered("unknown")).toBe(false);
    expect(answered(null)).toBe(false);
  });
  it("reports an outage as inconclusive, not failed", async () => {
    const { inconclusive } = await import("../eval/run");
    const md = inconclusive("smoke", ["q008", "q013"], 20);
    expect(md).toContain("INCONCLUSIVE");
    expect(md).toContain("2 of 20");
    expect(md).not.toContain("FAILED");
  });
});
