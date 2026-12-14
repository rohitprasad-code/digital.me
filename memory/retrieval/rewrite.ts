/**
 * Standalone query rewrite. A follow-up ("and before that?") means nothing
 * to the retriever on its own, so a small, fast model turns it plus the
 * recent turns into a question that stands alone. Only the search query
 * changes; the answering model still sees the user's own words.
 */
import { getLLMProvider, type ChatMessage } from "../../model/providers/provider";

export type Turn = { role: "user" | "assistant" | "system"; content: string };

const MAX_TURNS = 6;

const SYSTEM = `You rewrite the last user message of a chat with Rohit Prasad into one standalone search query.
Replace pronouns and references ("that", "the second one", "there", "before that") with what they refer to in the earlier turns.
If the last message already stands alone, return it unchanged.
Output only the rewritten question: no quotes, no explanation.`;

/** True when there is an earlier turn the last message could refer to. */
export function hasHistory(messages: Turn[]): boolean {
  return messages.filter((m) => m.role !== "system").length > 1;
}

export function rewritePrompt(messages: Turn[]): ChatMessage[] {
  const turns = messages.filter((m) => m.role !== "system").slice(-MAX_TURNS);
  const last = turns[turns.length - 1];
  const earlier = turns
    .slice(0, -1)
    .map((t) => `${t.role}: ${t.content.slice(0, 500)}`)
    .join("\n");
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: `Earlier turns:\n${earlier}\n\nLast user message: ${last.content}` },
  ];
}

function cleanRewrite(text: string, original: string): string {
  const line = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim().split("\n")[0].replace(/^["'`]|["'`]$/g, "").trim();
  // An empty or runaway answer is worse than the original question.
  return line && line.length <= original.length * 4 + 200 ? line : original;
}

/**
 * QUERY_REWRITE=off disables it. REWRITE_PROVIDER / REWRITE_MODEL pick the
 * model (default: Groq's openai/gpt-oss-20b). On any error the original
 * question is used, so a rewrite failure never blocks an answer.
 */
export async function rewriteStandalone(messages: Turn[], signal?: AbortSignal): Promise<string> {
  const original = messages[messages.length - 1]?.content ?? "";
  if (process.env.QUERY_REWRITE === "off" || !hasHistory(messages)) return original;
  const providerName = process.env.REWRITE_PROVIDER || "groq";
  const model = process.env.REWRITE_MODEL || (providerName === "groq" ? "openai/gpt-oss-20b" : undefined);
  try {
    const res = await getLLMProvider(providerName).chat(rewritePrompt(messages), { temperature: 0, model, signal });
    return cleanRewrite(res.content, original);
  } catch {
    return original;
  }
}
