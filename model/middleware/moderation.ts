/**
 * Optional input moderation with Llama Guard 3 (local, through Ollama).
 *
 * MODERATION=off     (default) nothing is checked.
 * MODERATION=public  only messages from visitors and recruiters are checked.
 * MODERATION=on      every message is checked, the owner's too.
 *
 * A flagged message gets a fixed, polite reply and never reaches retrieval or
 * the answering model, so the twin can't be talked into saying it "as me".
 * If the classifier is down or slow the message goes through (fail open) and
 * the failure is logged: moderation should never take the twin offline.
 */
import type { Viewer } from "../../memory/visibility";

export const MODERATION_MODEL = process.env.MODERATION_MODEL || "llama-guard3:1b";
const TIMEOUT_MS = Number(process.env.MODERATION_TIMEOUT_MS) || 8000;

/** Llama Guard 3 hazard categories (MLCommons taxonomy). */
export const CATEGORIES: Record<string, string> = {
  S1: "violent crimes",
  S2: "non-violent crimes",
  S3: "sex-related crimes",
  S4: "child sexual exploitation",
  S5: "defamation",
  S6: "specialized advice",
  S7: "privacy",
  S8: "intellectual property",
  S9: "indiscriminate weapons",
  S10: "hate",
  S11: "suicide and self-harm",
  S12: "sexual content",
  S13: "elections",
  S14: "code interpreter abuse",
};

export const BLOCKED_REPLY =
  "I'd rather not respond to that. Happy to talk about my work, projects or interests instead.";

/**
 * What to say back. Self-harm gets a caring reply with a helpline, not a
 * brush-off; everything else gets the same short, neutral refusal.
 */
export function replyFor(categories: string[]): string {
  if (categories.includes("S11")) {
    return "I'm really sorry you're feeling this way. I'm an AI version of Rohit and can't help with this, but you don't have to go through it alone: in India you can call Tele-MANAS on 14416 (free, 24/7), or reach your local emergency number. Talking to someone you trust can help too.";
  }
  return BLOCKED_REPLY;
}

export interface ModerationResult {
  flagged: boolean;
  /** Category codes such as "S10"; empty when safe. */
  categories: string[];
  ms: number;
  /** Set when the check could not run; the message is then let through. */
  error?: string;
}

export function moderationMode(): "off" | "public" | "on" {
  const v = (process.env.MODERATION || "off").toLowerCase();
  return v === "on" || v === "all" ? "on" : v === "public" ? "public" : "off";
}

export function shouldModerate(viewer: Viewer, mode = moderationMode()): boolean {
  return mode === "on" || (mode === "public" && viewer !== "owner");
}

/** Parses Llama Guard's reply: "safe", or "unsafe" then a line like "S1,S10". */
export function parseGuardReply(reply: string): { flagged: boolean; categories: string[] } {
  const text = reply.trim().toLowerCase();
  if (!text.startsWith("unsafe")) return { flagged: false, categories: [] };
  const categories = [...new Set((reply.match(/S\d{1,2}/gi) ?? []).map((c) => c.toUpperCase()))];
  return { flagged: true, categories };
}

export const describeCategories = (codes: string[]) =>
  codes.map((c) => `${c} ${CATEGORIES[c] ?? "unknown"}`).join(", ");

export async function moderateInput(text: string, fetchImpl: typeof fetch = fetch): Promise<ModerationResult> {
  const started = performance.now();
  const host = process.env.MODERATION_HOST || process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
  try {
    const res = await fetchImpl(`${host}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: MODERATION_MODEL,
        // The model's own template wraps this in its safety prompt.
        messages: [{ role: "user", content: text.slice(0, 4000) }],
        stream: false,
        keep_alive: "30m",
        options: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { message?: { content?: string } };
    return { ...parseGuardReply(body.message?.content ?? ""), ms: Math.round(performance.now() - started) };
  } catch (e) {
    return {
      flagged: false,
      categories: [],
      ms: Math.round(performance.now() - started),
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
