/**
 * The chat page's conversation: what is shown, what of it is sent to the model,
 * and the copy that survives a page reload. Browser-safe, no React.
 */
import type { ChatSource } from "./chat_events";

export type Message = {
  role: "user" | "assistant";
  content: string;
  /** Shown in the UI but never sent to the model (errors, "Stopped"). */
  uiOnly?: boolean;
  /** On a notice: the question that got no answer, so it can be asked again. */
  retry?: string;
  /** Chunks the answer cited, shown as chips under it. */
  sources?: ChatSource[];
  /** The answer's trace id, for 👍/👎 feedback. */
  traceId?: string;
  /** The twin didn't have the answer: offer questions it can answer. */
  idk?: boolean;
  /** The question was asked by voice: read the answer aloud. */
  spoken?: boolean;
};

export type Turn = Pick<Message, "role" | "content">;

/** Below the server's defaults (model/middleware/input_limits.ts), so a long chat never hits them. */
export const HISTORY_LIMITS = { turns: 40, chars: 20_000 };

/**
 * The turns to send with a new question. A question that never got an answer
 * (stopped, failed, refused) is left out, or the model would answer it as well.
 * The oldest exchanges are dropped when the conversation outgrows the limits.
 */
export function turnsToSend(messages: Message[], question: string, limits = HISTORY_LIMITS): Turn[] {
  const real = messages.filter((m) => !m.uiOnly);
  const exchanges: [Turn, Turn][] = [];
  real.forEach((m, i) => {
    const reply = real[i + 1];
    if (m.role !== "user" || reply?.role !== "assistant") return;
    exchanges.push([
      { role: "user", content: m.content },
      { role: "assistant", content: reply.content },
    ]);
  });

  let turns = 1;
  let chars = question.length;
  let from = exchanges.length;
  while (from > 0) {
    const [q, a] = exchanges[from - 1];
    turns += 2;
    chars += q.content.length + a.content.length;
    if (turns > limits.turns || chars > limits.chars) break;
    from--;
  }
  return [...exchanges.slice(from).flat(), { role: "user", content: question }];
}

/** "in about 5 minutes", from a Retry-After header in seconds. */
export function retryWhen(seconds: number): string {
  if (!seconds) return "a little later";
  if (seconds < 90) return `in about ${Math.ceil(seconds)} seconds`;
  if (seconds < 5400) return `in about ${Math.ceil(seconds / 60)} minutes`;
  return `in about ${Math.round(seconds / 3600)} hours`;
}

const STORAGE_KEY = "digitalme_chat";

export interface SavedChat {
  sessionId: string;
  messages: Message[];
}

export const newSessionId = () =>
  // randomUUID is missing on plain-http pages, e.g. the dashboard opened over the local network.
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now());

/** Turns the stored text back into a conversation; anything unreadable is a new one. */
export function parseChat(raw: string | null): SavedChat {
  const empty = { sessionId: newSessionId(), messages: [] };
  if (!raw) return empty;
  try {
    const saved = JSON.parse(raw) as SavedChat;
    const valid =
      typeof saved.sessionId === "string" &&
      Array.isArray(saved.messages) &&
      saved.messages.every((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string");
    if (!valid) return empty;
    // An old answer must not start talking by itself after a reload.
    const messages = saved.messages.map((m) => ({ ...m, spoken: undefined }));
    const last = messages[messages.length - 1];
    if (last?.role === "user") {
      messages.push({ role: "assistant", content: "The page was reloaded before the answer arrived.", uiOnly: true, retry: last.content, spoken: undefined });
    }
    return { sessionId: saved.sessionId, messages };
  } catch {
    return empty;
  }
}

/** sessionStorage: kept over a reload, gone when the tab is closed. */
export function loadChat(): SavedChat {
  try {
    return parseChat(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return parseChat(null); // on the server, or storage is blocked
  }
}

export function saveChat(chat: SavedChat): void {
  try {
    if (chat.messages.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(chat));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is full or blocked: the chat still works, it just won't survive a reload.
  }
}
