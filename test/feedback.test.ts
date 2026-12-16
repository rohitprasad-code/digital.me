import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { logHallucination, annotateTrace } = vi.hoisted(() => ({
  logHallucination: vi.fn(async (...a: unknown[]) => void a),
  annotateTrace: vi.fn(async (...a: unknown[]) => a.length >= 0),
}));
vi.mock("@/memory/vector_store", () => ({ VectorStore: class { logHallucination = logHallucination; } }));
vi.mock("../memory/vector_store", () => ({ VectorStore: class { logHallucination = logHallucination; } }));
vi.mock("@/utils/tracing", () => ({ annotateTrace }));

import { rememberAnswer, findAnswer, allowFeedback, thumbsDownNote, _resetFeedback, newAnswerId } from "../memory/feedback";
import { POST } from "../app/api/feedback/route";
import { feedbackCases } from "../eval/from_feedback";

const T = "a".repeat(32);
const post = (body: unknown, ip = "1.2.3.4") =>
  POST(new NextRequest("http://x/api/feedback", { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": ip } }));

beforeEach(() => {
  _resetFeedback();
  logHallucination.mockClear();
  annotateTrace.mockClear();
});

describe("answer store", () => {
  it("finds a recent answer and forgets it after 2 hours", () => {
    rememberAnswer(T, { question: "q", answer: "a", model: "m" }, 0);
    expect(findAnswer(T, 60_000)?.answer).toBe("a");
    expect(findAnswer(T, 2 * 60 * 60 * 1000 + 1)).toBeUndefined();
  });

  it("keeps at most 500 answers, dropping the oldest", () => {
    for (let i = 0; i < 510; i++) rememberAnswer(`id${i}`, { question: "q", answer: String(i), model: "m" }, 1000 + i);
    expect(findAnswer("id0", 2000)).toBeUndefined();
    expect(findAnswer("id509", 2000)?.answer).toBe("509");
  });

  it("makes 32-character hex ids", () => {
    expect(newAnswerId()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("limits feedback to 30 per client per hour", () => {
    for (let i = 0; i < 30; i++) expect(allowFeedback("ip", i)).toBe(true);
    expect(allowFeedback("ip", 31)).toBe(false);
    expect(allowFeedback("other", 31)).toBe(true);
    expect(allowFeedback("ip", 60 * 60 * 1000 + 100)).toBe(true);
  });
});

describe("POST /api/feedback", () => {
  it("scores a 👍 in the trace and logs nothing for review", async () => {
    rememberAnswer(T, { question: "Where do you work?", answer: "TCS", model: "m" });
    const res = await post({ traceId: T, rating: "up" });
    expect(res.status).toBe(200);
    expect(annotateTrace).toHaveBeenCalledWith(T, "user_feedback", { label: "thumbs_up", score: 1, explanation: undefined });
    expect(logHallucination).not.toHaveBeenCalled();
  });

  it("turns a 👎 into a review entry with the server's own question and answer", async () => {
    rememberAnswer(T, { question: "Where do you work?", answer: "Google", model: "m" });
    const res = await post({ traceId: T, rating: "down", comment: "I work at TCS" });
    expect(res.status).toBe(200);
    expect(logHallucination).toHaveBeenCalledWith("Where do you work?", "Google", false, thumbsDownNote(T, "I work at TCS"));
    expect(annotateTrace).toHaveBeenCalledWith(T, "user_feedback", { label: "thumbs_down", score: 0, explanation: "I work at TCS" });
  });

  it("counts only the first vote on an answer", async () => {
    rememberAnswer(T, { question: "q", answer: "a", model: "m" });
    await post({ traceId: T, rating: "down" });
    const again = await post({ traceId: T, rating: "down" });
    expect(await again.json()).toEqual({ ok: true, alreadyRated: "down" });
    expect(logHallucination).toHaveBeenCalledTimes(1);
  });

  it("rejects unknown or expired answers and bad input", async () => {
    expect((await post({ traceId: T, rating: "down" })).status).toBe(404);
    expect((await post({ traceId: "nope", rating: "down" })).status).toBe(400);
    expect((await post({ traceId: T, rating: "meh" })).status).toBe(400);
    expect((await post({ traceId: T, rating: "down", comment: "x".repeat(1001) })).status).toBe(400);
  });

  it("returns 429 once a client sends too much", async () => {
    for (let i = 0; i < 30; i++) await post({ traceId: T, rating: "up" }, "9.9.9.9");
    expect((await post({ traceId: T, rating: "up" }, "9.9.9.9")).status).toBe(429);
  });
});

describe("feedbackCases", () => {
  const row = (feedback: string | null, id = "r1") => ({
    id, query: "Where do you work?", response: "Google", isSafe: false, feedback, createdAt: "2026-12-17T00:00:00Z",
  });

  it("turns 👎 rows into cases with an empty gold answer, once each", () => {
    const seen = new Set<string>();
    const rows = [row(thumbsDownNote(T, "I work at TCS")), row("grounding said unsafe"), row(thumbsDownNote(T))];
    const cases = feedbackCases(rows, seen);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      id: `fb-${T.slice(0, 12)}`, question: "Where do you work?", bad_answer: "Google", comment: "I work at TCS", gold_answer: "", trace_id: T,
    });
    expect(feedbackCases(rows, seen)).toHaveLength(0);
  });

  it("keeps an empty comment empty", () => {
    expect(feedbackCases([row(thumbsDownNote("b".repeat(32)), "r2")], new Set())[0].comment).toBe("");
  });
});
