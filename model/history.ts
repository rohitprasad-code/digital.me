import { createHash } from "crypto";

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

type Summarise = (turns: Turn[]) => Promise<string>;

export const SUMMARY_PREFIX = "Summary of the earlier conversation:";

const cache = new Map<string, string>();
const CACHE_LIMIT = 200;

/**
 * Keeps the last `keep` turns as they are and replaces older ones with one
 * summary turn once the history is longer than `maxTurns`. The kept part
 * starts on an assistant turn, so roles still alternate after the summary.
 * Summaries are cached by the turns they cover, since each request resends
 * the whole history.
 */
export async function compactHistory(
  turns: Turn[],
  summarise: Summarise,
  maxTurns = 10,
  keep = 6,
): Promise<{ turns: Turn[]; summarised: number }> {
  if (turns.length <= maxTurns) return { turns, summarised: 0 };
  let cut = turns.length - keep;
  if (turns[cut]?.role === "user") cut -= 1;
  if (cut <= 0) return { turns, summarised: 0 };
  const older = turns.slice(0, cut);
  const key = createHash("sha256").update(JSON.stringify(older)).digest("hex");
  let summary = cache.get(key);
  if (summary === undefined) {
    summary = (await summarise(older)).trim();
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(key, summary);
  }
  if (!summary) return { turns, summarised: 0 };
  return { turns: [{ role: "user", content: `${SUMMARY_PREFIX}\n${summary}` }, ...turns.slice(cut)], summarised: older.length };
}

export const SUMMARY_SYSTEM = `Summarise this conversation between a visitor and Rohit's digital twin in at most 120 words.
Keep names, numbers, dates, what the visitor asked about and what was already answered.
Do not add anything that is not in the conversation.`;

export function transcript(turns: Turn[]): string {
  return turns.map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`).join("\n");
}
