import type { ChatMessage } from "../../model/providers/provider";

export interface ExtractedFact {
  text: string;
  confidence: number;
}

type Chat = (messages: ChatMessage[], options?: { temperature?: number }) => Promise<{ content: string }>;

const MAX_FACTS = 5;
const MIN_CONFIDENCE = 0.3;

const SYSTEM = `You extract durable facts about Rohit (the owner of this digital twin) that the user states in a conversation.
Return only JSON: {"facts":[{"text":"...","confidence":0.0}]}
Rules:
- Only facts the user states as true, not questions, guesses or the assistant's own words.
- Each fact is one short third-person sentence about Rohit, e.g. "Rohit started a new job at Acme in December 2026."
- Skip greetings, opinions about the chat, and anything only true for this conversation.
- confidence is how clearly the user stated it, from 0 to 1.
- If there are no facts, return {"facts":[]}.`;

/** Skips the model call for turns that cannot hold a stated fact. */
export function mightHoldFact(message: string): boolean {
  const text = message.trim();
  if (text.length < 12) return false;
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  return sentences.some((s) => !s.trim().endsWith("?"));
}

/** Reads the model's reply leniently: code fences, prose around the JSON, bad entries. */
export function parseFacts(raw: string): ExtractedFact[] {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = (parsed as { facts?: unknown })?.facts;
  if (!Array.isArray(list)) return [];
  const facts: ExtractedFact[] = [];
  for (const item of list) {
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    const confidence = Number(item?.confidence);
    if (!text || !Number.isFinite(confidence)) continue;
    const clamped = Math.min(1, Math.max(0, confidence));
    if (clamped < MIN_CONFIDENCE) continue;
    facts.push({ text, confidence: clamped });
  }
  return facts.sort((a, b) => b.confidence - a.confidence).slice(0, MAX_FACTS);
}

/** Proposes facts from the latest user turn, with the previous assistant turn as context. */
export async function extractFacts(turns: ChatMessage[], chat: Chat): Promise<ExtractedFact[]> {
  const lastUser = [...turns].reverse().find((t) => t.role === "user");
  if (!lastUser || !mightHoldFact(lastUser.content)) return [];
  const idx = turns.lastIndexOf(lastUser);
  const before = turns.slice(Math.max(0, idx - 1), idx).filter((t) => t.role === "assistant");
  const transcript = [...before, lastUser]
    .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content}`)
    .join("\n");
  const res = await chat(
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: `<conversation>\n${transcript}\n</conversation>` },
    ],
    { temperature: 0 },
  );
  return parseFacts(res.content);
}
