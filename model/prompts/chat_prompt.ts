import { getSystemPrompt, type ContextMode } from "./core";

export const PROMPT_VERSION = "core@v4";

export type ChatTurn = { role: "user" | "assistant"; content: string };

export interface PromptChunk {
  id: string;
  source: string;
  content: string;
}

export interface PromptInput {
  mode: ContextMode;
  chunks: PromptChunk[];
  conversation: ChatTurn[];
  note?: string;
}

export interface BuiltPrompt {
  system: string;
  messages: ChatTurn[];
  context: string;
  version: string;
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const escapeBody = (s: string) => s.replace(/<\/(chunk|context|question|note)>/gi, "<\\/$1>");

export function formatContext(chunks: PromptChunk[]): string {
  if (chunks.length === 0) return "";
  const body = chunks
    .map(
      (c) =>
        `<chunk id="${escapeAttr(c.id)}" source="${escapeAttr(c.source)}">\n${escapeBody(c.content.trim())}\n</chunk>`,
    )
    .join("\n");
  return `<context>\n${body}\n</context>`;
}

export function buildPrompt({ mode, chunks, conversation, note }: PromptInput): BuiltPrompt {
  const system = getSystemPrompt(mode);
  const context = formatContext(chunks);
  const last = conversation[conversation.length - 1];
  if (!last || last.role !== "user") {
    return { system, messages: conversation, context, version: PROMPT_VERSION };
  }
  const turn = [
    context,
    `<question>\n${escapeBody(last.content)}\n</question>`,
    note ? `<note>\n${escapeBody(note)}\n</note>` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    system,
    messages: [...conversation.slice(0, -1), { role: "user", content: turn }],
    context,
    version: PROMPT_VERSION,
  };
}
