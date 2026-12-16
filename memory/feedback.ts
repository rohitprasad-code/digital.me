/**
 * Visitor feedback on answers. The chat route remembers each recent answer
 * under its trace id; a thumbs up or down names only that id, so the question
 * and answer stored for review are the ones the server actually produced,
 * never text the client sends.
 */
import { randomBytes } from "crypto";

export interface AnswerRecord {
  question: string;
  answer: string;
  model: string;
  at: number;
  rating?: "up" | "down";
}

const TTL_MS = 2 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;

// On globalThis: Next.js may load the chat and feedback routes as separate
// module copies, and both must see the same answers.
const shared = globalThis as unknown as { __feedbackAnswers?: Map<string, AnswerRecord>; __feedbackHits?: Map<string, { start: number; count: number }> };
const answers = (shared.__feedbackAnswers ??= new Map<string, AnswerRecord>());

/** A trace id for answers given while tracing is off, so feedback still works. */
export function newAnswerId(): string {
  return randomBytes(16).toString("hex");
}

export function rememberAnswer(id: string, record: Omit<AnswerRecord, "at">, now = Date.now()): void {
  answers.set(id, { ...record, at: now });
  // Oldest first: Map keeps insertion order.
  for (const [key, value] of answers) {
    if (answers.size <= MAX_ENTRIES && now - value.at <= TTL_MS) break;
    answers.delete(key);
  }
}

export function findAnswer(id: string, now = Date.now()): AnswerRecord | undefined {
  const record = answers.get(id);
  if (!record) return undefined;
  if (now - record.at > TTL_MS) {
    answers.delete(id);
    return undefined;
  }
  return record;
}

/** Feedback text stored on a 👎 hallucination log row; the eval export looks for this prefix. */
export const THUMBS_DOWN_PREFIX = "User feedback 👎";

export function thumbsDownNote(traceId: string, comment?: string): string {
  return `${THUMBS_DOWN_PREFIX}${comment ? `: ${comment}` : ""} (trace ${traceId})`;
}

/** Fixed-window limit per client, so a script can't flood the review queue. */
const WINDOW_MS = 60 * 60 * 1000;
const LIMIT = 30;
const hits = (shared.__feedbackHits ??= new Map<string, { start: number; count: number }>());

export function allowFeedback(client: string, now = Date.now()): boolean {
  const entry = hits.get(client);
  if (!entry || now - entry.start > WINDOW_MS) {
    if (hits.size > 5000) hits.clear();
    hits.set(client, { start: now, count: 1 });
    return true;
  }
  entry.count++;
  return entry.count <= LIMIT;
}

/** Test helper. */
export function _resetFeedback(): void {
  answers.clear();
  hits.clear();
}
