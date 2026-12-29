/**
 * Answer quality over time. Each answer appends one line to
 * data/metrics/answers.jsonl with its numbers (latency, tokens, grounding
 * verdict, "I don't know", retrieval), plus the redacted question, answer and
 * context so the nightly judge can grade a sample. Votes and judge scores are
 * appended as their own lines and joined by trace id.
 *
 * Lines older than METRICS_RETENTION_DAYS (default 30) are dropped once a day.
 */
import fs from "fs";
import path from "path";
import { redact } from "../utils/redact";

/** What produced an answer, so a change in quality can be traced to a change in one of these. */
export interface Versions {
  prompt: string;
  model: string;
  embed: string;
  /** Row count and newest update time of the memory index. */
  index: string | null;
}

export interface AnswerEvent {
  type: "answer";
  ts: number;
  traceId: string;
  latencyMs: number;
  model: string;
  path: "agent" | "workflow" | "cache";
  mode: string;
  inputTokens: number;
  outputTokens: number;
  llmCalls: number;
  /** Verdict on the first answer; UNSAFE means a correction loop ran. */
  grounding: "SAFE" | "UNSAFE" | "UNCHECKED" | "NONE";
  idk: boolean;
  retrievalFound: number;
  retrievalKept: number;
  topScore: number | null;
  question: string;
  answer: string;
  context: string;
  /** Missing on answers recorded before versions were kept. */
  versions?: Versions;
}
export interface FeedbackEvent { type: "feedback"; ts: number; traceId: string; rating: "up" | "down" }
export interface JudgeEvent { type: "judge"; ts: number; traceId: string; faithful: boolean; answered: boolean; reason: string; judge: string }
export type QualityEvent = AnswerEvent | FeedbackEvent | JudgeEvent;

const MAX_TEXT = 8000;

function file(): string {
  return process.env.METRICS_FILE || path.join(process.cwd(), "data", "metrics", "answers.jsonl");
}

function retentionMs(): number {
  const n = Number(process.env.METRICS_RETENTION_DAYS);
  return (Number.isFinite(n) && n > 0 ? n : 30) * 86_400_000;
}

/** Answers that decline instead of answering. Matches the twin's usual phrasings. */
const IDK =
  /\b(i (?:do not|don't) (?:know|have (?:that|this|any|a record|information|details|data))|i (?:could not|couldn't|can't|cannot) (?:verify|find|confirm|say)|(?:no|not in my) (?:record|information|data) (?:of|about|on|for)|i'm not sure|i am not sure|i have no (?:record|information|data))/i;

export function isIdk(answer: string): boolean {
  return IDK.test(answer);
}

let lastPrune = 0;

function append(event: QualityEvent): void {
  try {
    const f = file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (Date.now() - lastPrune > 86_400_000) {
      lastPrune = Date.now();
      pruneFile(f, Date.now());
    }
    fs.appendFileSync(f, JSON.stringify(event) + "\n");
  } catch (err) {
    console.warn("Quality metrics: could not write", err instanceof Error ? err.message : err);
  }
}

function pruneFile(f: string, now: number): void {
  if (!fs.existsSync(f)) return;
  const cutoff = now - retentionMs();
  const lines = fs.readFileSync(f, "utf-8").split("\n").filter(Boolean);
  const kept = lines.filter((l) => {
    try {
      return (JSON.parse(l) as QualityEvent).ts >= cutoff;
    } catch {
      return false;
    }
  });
  if (kept.length !== lines.length) fs.writeFileSync(f, kept.length ? kept.join("\n") + "\n" : "");
}

export function recordAnswer(e: Omit<AnswerEvent, "type" | "ts" | "idk" | "question" | "answer" | "context"> & { question: string; answer: string; context: string }): void {
  append({
    ...e,
    type: "answer",
    ts: Date.now(),
    idk: isIdk(e.answer),
    question: redact(e.question).slice(0, MAX_TEXT),
    answer: redact(e.answer).slice(0, MAX_TEXT),
    context: redact(e.context).slice(0, MAX_TEXT),
  });
}

export function recordFeedback(traceId: string, rating: "up" | "down"): void {
  append({ type: "feedback", ts: Date.now(), traceId, rating });
}

export function recordJudge(traceId: string, v: { faithful: boolean; answered: boolean; reason: string; judge: string }): void {
  append({ type: "judge", ts: Date.now(), traceId, ...v, reason: redact(v.reason) });
}

export function readEvents(sinceMs = 0): QualityEvent[] {
  const f = file();
  if (!fs.existsSync(f)) return [];
  const out: QualityEvent[] = [];
  for (const line of fs.readFileSync(f, "utf-8").split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line) as QualityEvent;
      if (e.ts >= sinceMs) out.push(e);
    } catch {
      // A half-written line from a crash; skip it.
    }
  }
  return out;
}

export interface DayStats {
  day: string;
  answers: number;
  groundingFailRate: number | null;
  uncheckedRate: number | null;
  idkRate: number | null;
  thumbsDown: number;
  thumbsUp: number;
  thumbsDownRate: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  avgTokens: number | null;
  avgTopScore: number | null;
  judged: number;
  faithfulRate: number | null;
  answeredRate: number | null;
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

const rate = (n: number, d: number) => (d ? n / d : null);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Day key in the owner's timezone, so "today" matches the clock on the wall. */
export function dayKey(ts: number, timeZone = process.env.METRICS_TIMEZONE || "Asia/Kolkata"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
}

/** Per-day metrics, newest first. Votes and judge scores count on the answer's day. */
export function summarize(events: QualityEvent[]): { days: DayStats[]; total: DayStats } {
  const answers = new Map<string, AnswerEvent>();
  for (const e of events) if (e.type === "answer") answers.set(e.traceId, e);
  const votes = new Map<string, "up" | "down">();
  const judged = new Map<string, JudgeEvent>();
  for (const e of events) {
    if (e.type === "feedback" && answers.has(e.traceId) && !votes.has(e.traceId)) votes.set(e.traceId, e.rating);
    if (e.type === "judge" && answers.has(e.traceId)) judged.set(e.traceId, e);
  }

  const stats = (day: string, list: AnswerEvent[]): DayStats => {
    const checked = list.filter((a) => a.grounding !== "NONE");
    const v = list.map((a) => votes.get(a.traceId)).filter(Boolean);
    const j = list.map((a) => judged.get(a.traceId)).filter((x): x is JudgeEvent => !!x);
    const down = v.filter((x) => x === "down").length;
    const scores = list.map((a) => a.topScore).filter((s): s is number => typeof s === "number");
    return {
      day,
      answers: list.length,
      groundingFailRate: rate(checked.filter((a) => a.grounding === "UNSAFE").length, checked.length),
      uncheckedRate: rate(checked.filter((a) => a.grounding === "UNCHECKED").length, checked.length),
      idkRate: rate(list.filter((a) => a.idk).length, list.length),
      thumbsDown: down,
      thumbsUp: v.length - down,
      thumbsDownRate: rate(down, v.length),
      p50LatencyMs: percentile(list.map((a) => a.latencyMs), 50),
      p95LatencyMs: percentile(list.map((a) => a.latencyMs), 95),
      avgTokens: avg(list.map((a) => a.inputTokens + a.outputTokens)),
      avgTopScore: avg(scores),
      judged: j.length,
      faithfulRate: rate(j.filter((x) => x.faithful).length, j.length),
      answeredRate: rate(j.filter((x) => x.answered).length, j.length),
    };
  };

  const byDay = new Map<string, AnswerEvent[]>();
  for (const a of answers.values()) {
    const k = dayKey(a.ts);
    byDay.set(k, [...(byDay.get(k) ?? []), a]);
  }
  const days = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([d, list]) => stats(d, list));
  return { days, total: stats("all", [...answers.values()]) };
}

/** "core@v8+direct#1a2b3c4d" -> "core@v8+direct": the hash differs per mode and profile. */
export const armOf = (promptVersion: string) => promptVersion.split("#")[0];

/** 95% Wilson interval for a rate; honest about small samples, unlike the plain percentage. */
export function wilson(ups: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96;
  const p = ups / n;
  const mid = p + (z * z) / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const d = 1 + (z * z) / n;
  return [Math.max(0, (mid - half) / d), Math.min(1, (mid + half) / d)];
}

export interface ArmStats {
  prompt: string;
  answers: number;
  votes: number;
  upRate: number | null;
  upRange: [number, number] | null;
  idkRate: number | null;
  p50LatencyMs: number | null;
  avgTokens: number | null;
}

/** Quality per prompt version and variant, most used first. Cached answers count for latency and votes alike. */
export function compareArms(events: QualityEvent[]): ArmStats[] {
  const votes = new Map<string, "up" | "down">();
  for (const e of events) if (e.type === "feedback" && !votes.has(e.traceId)) votes.set(e.traceId, e.rating);
  const arms = new Map<string, AnswerEvent[]>();
  for (const e of events) {
    if (e.type !== "answer") continue;
    const arm = e.versions ? armOf(e.versions.prompt) : "(not recorded)";
    arms.set(arm, [...(arms.get(arm) ?? []), e]);
  }
  return [...arms.entries()]
    .map(([prompt, list]) => {
      const v = list.map((a) => votes.get(a.traceId)).filter(Boolean);
      const ups = v.filter((x) => x === "up").length;
      return {
        prompt,
        answers: list.length,
        votes: v.length,
        upRate: rate(ups, v.length),
        upRange: wilson(ups, v.length),
        idkRate: rate(list.filter((a) => a.idk).length, list.length),
        p50LatencyMs: percentile(list.map((a) => a.latencyMs), 50),
        avgTokens: avg(list.map((a) => a.inputTokens + a.outputTokens)),
      };
    })
    .sort((a, b) => b.answers - a.answers);
}
