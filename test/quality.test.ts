import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { isIdk, percentile, summarize, recordAnswer, recordFeedback, recordJudge, readEvents, dayKey, type AnswerEvent, type QualityEvent } from "../memory/quality";
import { withRequestStats, addUsage, noteGrounding } from "../utils/request_stats";
import { sampleForJudging } from "../jobs/online_judge";

const base: Omit<AnswerEvent, "traceId" | "ts"> = {
  type: "answer", latencyMs: 1000, model: "m", path: "workflow", mode: "default",
  inputTokens: 100, outputTokens: 20, llmCalls: 2, grounding: "SAFE", idk: false,
  retrievalFound: 10, retrievalKept: 3, topScore: 0.5, question: "q", answer: "a", context: "c",
};
const DAY1 = Date.UTC(2026, 11, 15, 6);
const DAY2 = Date.UTC(2026, 11, 16, 6);
const ans = (traceId: string, ts: number, over: Partial<AnswerEvent> = {}): AnswerEvent => ({ ...base, traceId, ts, ...over });

describe("isIdk", () => {
  it("spots the twin's ways of declining", () => {
    for (const a of [
      "I don't know where I'll be next year.",
      "I don't have that information in my records.",
      "I'm sorry, I could not verify that information in my local memory.",
      "I have no record of working at Google.",
      "I'm not sure about that.",
    ]) expect(isIdk(a), a).toBe(true);
  });
  it("leaves real answers alone", () => {
    for (const a of ["I work at TCS in Pune.", "I know Python, TypeScript and Go.", "My last run was 11 km."]) expect(isIdk(a), a).toBe(false);
  });
});

describe("percentile", () => {
  it("uses the nearest-rank method", () => {
    const xs = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(xs, 50)).toBe(10);
    expect(percentile(xs, 95)).toBe(19);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNull();
  });
});

describe("summarize", () => {
  const events: QualityEvent[] = [
    ans("t1", DAY1, { latencyMs: 1000, grounding: "SAFE" }),
    ans("t2", DAY1, { latencyMs: 3000, grounding: "UNSAFE", idk: true }),
    ans("t3", DAY1, { latencyMs: 9000, grounding: "UNCHECKED", topScore: null }),
    ans("t4", DAY1, { latencyMs: 2000, grounding: "NONE" }),
    ans("t5", DAY2, { latencyMs: 500 }),
    { type: "feedback", ts: DAY1, traceId: "t1", rating: "up" },
    { type: "feedback", ts: DAY1, traceId: "t2", rating: "down" },
    { type: "feedback", ts: DAY1, traceId: "t2", rating: "up" },
    { type: "feedback", ts: DAY1, traceId: "gone", rating: "down" },
    { type: "judge", ts: DAY2, traceId: "t2", faithful: false, answered: true, reason: "r", judge: "gemini" },
    { type: "judge", ts: DAY2, traceId: "t1", faithful: true, answered: true, reason: "r", judge: "gemini" },
  ];
  const { days, total } = summarize(events);

  it("groups by day, newest first", () => {
    expect(days.map((d) => d.day)).toEqual([dayKey(DAY2), dayKey(DAY1)]);
    expect(total.answers).toBe(5);
  });

  it("computes each rate over the right denominator", () => {
    const d1 = days[1];
    expect(d1.answers).toBe(4);
    // NONE (no grounding run) is left out of the grounding rates.
    expect(d1.groundingFailRate).toBeCloseTo(1 / 3);
    expect(d1.uncheckedRate).toBeCloseTo(1 / 3);
    expect(d1.idkRate).toBe(0.25);
    // Only the first vote per answer counts; votes for unknown answers are ignored.
    expect([d1.thumbsUp, d1.thumbsDown, d1.thumbsDownRate]).toEqual([1, 1, 0.5]);
    expect(d1.p50LatencyMs).toBe(2000);
    expect(d1.p95LatencyMs).toBe(9000);
    expect(d1.avgTokens).toBe(120);
    expect(d1.avgTopScore).toBe(0.5);
    // Judge scores count on the answer's day, not the night they ran.
    expect([d1.judged, d1.faithfulRate]).toEqual([2, 0.5]);
    expect(days[0].judged).toBe(0);
  });

  it("returns empty rates rather than zero when there's nothing to measure", () => {
    expect(days[0].thumbsDownRate).toBeNull();
    expect(days[0].faithfulRate).toBeNull();
  });
});

describe("recording", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "quality-"));
    process.env.METRICS_FILE = path.join(dir, "answers.jsonl");
  });
  afterEach(() => {
    delete process.env.METRICS_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stores redacted text and flags declines", () => {
    recordAnswer({ ...base, traceId: "x", question: "mail me at a@b.com", answer: "I don't have that information.", context: "call +91 98765 43210" });
    recordFeedback("x", "down");
    recordJudge("x", { faithful: true, answered: false, reason: "key gsk_" + "k".repeat(30), judge: "gemini" });
    const [a, f, j] = readEvents();
    expect(a).toMatchObject({ type: "answer", question: "mail me at [EMAIL]", context: "call [PHONE]", idk: true });
    expect(f).toMatchObject({ type: "feedback", rating: "down" });
    expect(j.type === "judge" && j.reason).toBe("key [REDACTED]");
  });

  it("skips a half-written line", () => {
    fs.writeFileSync(process.env.METRICS_FILE!, '{"type":"feedback","ts":1,"traceId":"a","rating":"up"}\n{"type":"ans');
    expect(readEvents()).toHaveLength(1);
  });
});

describe("request stats", () => {
  it("adds up tokens and grounding verdicts for one request only", async () => {
    const stats = await withRequestStats(async (s) => {
      addUsage({ input: 100, output: 10 });
      await Promise.resolve();
      addUsage({ input: 50 });
      noteGrounding("UNSAFE");
      noteGrounding("SAFE");
      return s;
    });
    expect(stats).toEqual({ inputTokens: 150, outputTokens: 10, llmCalls: 2, grounding: ["UNSAFE", "SAFE"] });
    addUsage({ input: 999 }); // outside a request: ignored
    expect(stats.inputTokens).toBe(150);
  });
});

describe("sampleForJudging", () => {
  it("takes up to n unjudged answers", () => {
    const events: QualityEvent[] = [ans("a", 1), ans("b", 2), ans("c", 3), { type: "judge", ts: 4, traceId: "b", faithful: true, answered: true, reason: "", judge: "g" }];
    const picked = sampleForJudging(events, 5, () => 0.3).map((a) => a.traceId).sort();
    expect(picked).toEqual(["a", "c"]);
    expect(sampleForJudging(events, 1)).toHaveLength(1);
  });
});
