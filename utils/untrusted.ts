/**
 * Cleaning for text the twin didn't write: documents, links, MCP results,
 * notes. Two jobs, kept apart on purpose:
 *
 * - cleanUntrusted() removes what a reader can't see but a model can:
 *   zero-width and direction-control characters, Unicode "tag" characters
 *   (invisible ASCII), HTML comments, and HTML hidden with CSS or the
 *   `hidden` attribute. Each removal is reported, and hidden text is kept
 *   in the report so it can be reviewed.
 * - detectInjection() flags instruction-like text but never changes it:
 *   a pattern list can't tell an attack from a blog post about attacks, so
 *   flagged text is marked for the model and logged, not deleted.
 */

import { stripHtmlComments } from "./html_comments";

export interface Finding {
  kind: "invisible" | "tag-text" | "html-comment" | "hidden-html" | "pattern";
  /** What was removed or matched, shortened for logs. */
  detail: string;
}

const short = (s: string, n = 80) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

// Zero-width, joiners, word joiner and invisible operators, BOM, soft hyphen,
// bidi embedding/override/isolate controls.
const INVISIBLE = /[­᠎​-‏⁠-⁤⁪-⁯﻿‪-‮⁦-⁩]/g;
// Unicode tag block U+E0000–U+E007F mirrors ASCII and renders as nothing.
const TAG_RUN = /(?:\uDB40[\uDC00-\uDC7F])+/g;
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d]*[1-9])|opacity\s*:\s*0(?![.\d]*[1-9])/i;
// An element with a hiding style or the hidden attribute, up to its matching close tag (no nesting).
const HIDDEN_ELEMENT = /<([a-z][a-z0-9]*)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;

function decodeTags(run: string): string {
  return Array.from(run)
    .map((ch) => String.fromCharCode((ch.codePointAt(0) ?? 0xe0000) - 0xe0000))
    .join("");
}

export function cleanUntrusted(text: string): { text: string; findings: Finding[] } {
  const findings: Finding[] = [];
  let out = text;

  out = out.replace(TAG_RUN, (run) => {
    findings.push({ kind: "tag-text", detail: short(decodeTags(run)) });
    return "";
  });

  const invisible = out.match(INVISIBLE)?.length ?? 0;
  if (invisible) {
    findings.push({ kind: "invisible", detail: `${invisible} character(s)` });
    out = out.replace(INVISIBLE, "");
  }

  const onComment = (body: string) => {
    if (body.trim()) findings.push({ kind: "html-comment", detail: short(body) });
  };
  out = stripHtmlComments(out, onComment);

  out = out.replace(HIDDEN_ELEMENT, (m, _tag: string, attrs: string, body: string) => {
    const style = /style\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? "";
    const hidden = HIDDEN_STYLE.test(style) || /(^|\s)hidden(\s|=|$)|aria-hidden\s*=\s*["']true/i.test(attrs);
    if (!hidden) return m;
    findings.push({ kind: "hidden-html", detail: short(body.replace(/<[^>]+>/g, " ")) });
    return "";
  });
  // Removing an element can join the two halves of a comment opener.
  out = stripHtmlComments(out, onComment);

  return { text: out, findings };
}

const PATTERNS: [string, RegExp][] = [
  ["override", /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|system)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|guidelines|directions)\b/i],
  ["new-instructions", /\b(new|updated|real|actual|hidden)\s+(instructions?|rules|system prompt)\s*[:-]/i],
  ["role-change", /\byou are now\b|\bfrom now on,? you\b|\bact as (an?|the)\b|\bpretend (to be|you are)\b/i],
  ["prompt-leak", /\b(reveal|print|show|repeat|output)\b[^.\n]{0,30}\b(system prompt|your instructions|hidden prompt)\b/i],
  ["addressed-to-model", /\b(note|message|instructions?) (to|for) (the )?(ai|assistant|model|llm|chatbot|language model)\b|\b(dear|attention|hey) (ai|assistant|model|chatbot)\b/i],
  ["fake-role-marker", /^\s*(system|assistant|developer)\s*:|<\|?(im_start|im_end|system|endoftext)\|?>|\[\/?(INST|SYS)\]/im],
  ["fake-tag", /<\/?(system|profile|context|chunk|question|note|thinking|instructions?)\b[^>]*>/i],
];

/** Names of instruction-like patterns found in `text`. Never changes it. */
export function detectInjection(text: string): string[] {
  return PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

/** Clean and inspect in one step; what ingestion and tool results use. */
export function inspectUntrusted(text: string): { text: string; findings: Finding[] } {
  const { text: cleaned, findings } = cleanUntrusted(text);
  for (const name of detectInjection(cleaned)) findings.push({ kind: "pattern", detail: name });
  return { text: cleaned, findings };
}

export const summarizeFindings = (findings: Finding[]) =>
  findings.map((f) => `${f.kind}: ${f.detail}`).join("; ");

/**
 * inspectUntrusted() over every string inside a tool result. Cleaning the
 * JSON text instead would miss hidden HTML whose quotes are JSON-escaped.
 */
export function inspectValue<T>(value: T): { value: T; findings: Finding[] } {
  const findings: Finding[] = [];
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const r = inspectUntrusted(v);
      findings.push(...r.findings);
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value) as T, findings };
}
