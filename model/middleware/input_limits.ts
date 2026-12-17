/**
 * Size limits on what a visitor sends, checked before any embedding, search or
 * model call. Without them one pasted novel is embedded, rejected by Groq as
 * too large, then handed to the next provider in the fallback chain (a slow
 * local model took 194 s on 190k characters).
 */
export const LIMITS = {
  /** The newest message. */
  messageChars: Number(process.env.MAX_MESSAGE_CHARS) || 4000,
  /** All messages in the request together. */
  totalChars: Number(process.env.MAX_CONVERSATION_CHARS) || 24000,
  /** Turns in the request. */
  messages: Number(process.env.MAX_MESSAGES) || 50,
};

export type LimitCheck = { ok: true } | { ok: false; reason: string; message: string };

export function checkInputLimits(messages: unknown, limits = LIMITS): LimitCheck {
  if (!Array.isArray(messages)) return { ok: false, reason: "bad-request", message: "Messages must be a list." };
  const too = (reason: string, message: string): LimitCheck => ({ ok: false, reason, message });
  if (messages.length > limits.messages) {
    return too("too-many-messages", `This conversation is too long. Start a new chat to keep going.`);
  }
  const lengths = messages.map((m) => (typeof m?.content === "string" ? m.content.length : 0));
  const newest = lengths[lengths.length - 1] ?? 0;
  if (newest > limits.messageChars) {
    return too("message-too-long", `That message is too long (${newest.toLocaleString("en")} characters). Please keep it under ${limits.messageChars.toLocaleString("en")}.`);
  }
  if (lengths.reduce((a, b) => a + b, 0) > limits.totalChars) {
    return too("conversation-too-long", `This conversation is too long. Start a new chat to keep going.`);
  }
  return { ok: true };
}
