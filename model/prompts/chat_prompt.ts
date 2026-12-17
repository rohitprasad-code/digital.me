import { getSystemPrompt, type ContextMode } from "./core";
import { detectInjection } from "../../utils/untrusted";

export const PROMPT_VERSION = "core@v6";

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
/**
 * Any tag-like text (opening or closing, any name) and chat-template markers
 * become &lt;…&gt;, so text inside a chunk or question can't close the
 * <chunk>/<context> it sits in or open a fake <profile>, <system> or <note>.
 * Models read the escaped form fine, so code and HTML in chunks stay usable.
 */
export const escapeBody = (s: string) =>
  s
    .replace(/<(\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?)>/g, "&lt;$1&gt;")
    .replace(/<(\|[^<>|]{1,40}\|)>/g, "&lt;$1&gt;");

/**
 * Spotlighting: a chunk with instruction-like text is marked, so the model is
 * told at that spot that the text tries to give orders. Detected at prompt
 * time, so chunks stored before ingest cleaning existed are covered too.
 */
const flagAttr = (content: string) => {
  const hits = detectInjection(content);
  return hits.length ? ` untrusted-instructions="${escapeAttr(hits.join(","))}"` : "";
};

export function formatContext(chunks: PromptChunk[]): string {
  if (chunks.length === 0) return "";
  const body = chunks
    .map(
      (c) =>
        `<chunk id="${escapeAttr(c.id)}" source="${escapeAttr(c.source)}"${flagAttr(c.content)}>\n${escapeBody(c.content.trim())}\n</chunk>`,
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
