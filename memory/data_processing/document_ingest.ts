import crypto from "crypto";
import { z } from "zod";
import type { EmbeddingPipeline } from "../../jobs/embedding_pipeline";
import { getLLMProvider, type LLMProvider } from "../../model/providers/provider";
import { chatJson } from "../../model/structured";
import { log } from "../../utils/logger";
import { contactEntries, stripEntries } from "../../model/middleware/output_filter";
import { processDocument } from "./index";

export type IngestOutcome = "unchanged" | "stored" | "partial";

/**
 * One schema for every document. Instead of a schema per document type, the
 * model lists the document's items and names each item's kind itself
 * ("experience", "project", "skill", "certificate", ...). A resume, a
 * certificate and a notes file all fit, with no code per type.
 */
export const DocumentSchema = z.object({
  title: z.string(),
  summary: z.string().default(""),
  items: z
    .array(
      z.object({
        kind: z.string(),
        name: z.string(),
        // Years sometimes come back as numbers (2024).
        date: z.union([z.string(), z.number()]).transform(String).optional(),
        details: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});
export type DocumentData = z.infer<typeof DocumentSchema>;

/** Keeps one extraction call inside the free-tier token limits (~6k tokens). */
export const MAX_EXTRACT_CHARS = 24000;

const PROMPT = `Extract the content of the document below as JSON with exactly this shape:
{
  "title": "short title of the document",
  "summary": "1-2 sentence summary",
  "items": [
    { "kind": "one lowercase word, e.g. experience, project, education, skill, certificate, event, note",
      "name": "what the item is called",
      "date": "date or period if stated",
      "details": ["each relevant fact about the item"] }
  ]
}
One item per distinct thing (each job, each project, each skill group, ...). Use only information in the document; do not add or infer anything.
Keep every URL: when the text has a Markdown link [text](url) for an item, add a detail "Link: url" to that item.`;

/** Turns extracted data into self-contained chunks: an overview plus one per item. */
export function toChunks(data: DocumentData): { text: string; meta: Record<string, string> }[] {
  const overview = [`Document: ${data.title}`, data.summary && `Summary: ${data.summary}`]
    .filter(Boolean)
    .join("\n");
  return [
    { text: overview, meta: { type: "overview" } },
    ...data.items.map((item) => {
      const kind = item.kind.trim().toLowerCase() || "item";
      const head = `${kind[0].toUpperCase()}${kind.slice(1)}: ${item.name}${item.date ? ` (${item.date})` : ""}`;
      const body = item.details.map((d) => `- ${d}`).join("\n");
      return {
        // The title gives a lone chunk its context ("from Resume of Rohit").
        text: `${head} [from ${data.title}]${body ? `\n${body}` : ""}`,
        meta: { type: kind, name: item.name },
      };
    }),
  ];
}

export async function extractDocument(text: string, filename: string, provider: LLMProvider) {
  if (text.length > MAX_EXTRACT_CHARS) {
    log.warn(`${filename}: extracting from the first ${MAX_EXTRACT_CHARS} chars; raw chunks cover the rest.`);
  }
  return chatJson(
    provider,
    [{ role: "user", content: `${PROMPT}\n\nFilename: ${filename}\nDocument:\n${text.slice(0, MAX_EXTRACT_CHARS)}` }],
    DocumentSchema,
    // Deterministic extraction keeps chunk text, and so hashes, stable.
    { temperature: 0, label: `Extract ${filename}` },
  );
}

/** Stable fingerprint of a file version: same text -> same hash. */
export function fileHashOf(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Ingests any text document (PDF text, notes, markdown):
 *
 *  1. Same text as last time -> skip, with no LLM call. The LLM's output can
 *     differ between runs, so deduplication is keyed on the *file*, never on
 *     what the model returned.
 *  2. Otherwise extract with the one generic schema -> chunks, plus
 *     structure-aware raw-text chunks so nothing is lost if extraction misses
 *     something (or fails: then only raw chunks are stored).
 *  3. Every row carries `fileHash`; once all rows are stored, rows of older
 *     versions (or of an earlier failed attempt) are deleted. If any
 *     embedding failed the old version is kept and the next sync finishes.
 */
export async function ingestDocument(
  text: string,
  filename: string,
  pipeline: EmbeddingPipeline,
  provider: LLMProvider = getLLMProvider(),
): Promise<IngestOutcome> {
  // Remove the owner's contact details before hashing and extraction, so the
  // extraction model never sees them and no stored chunk can hold them.
  text = stripEntries(text, contactEntries()).text;
  const fileHash = fileHashOf(text);
  if (await pipeline.isSourceCurrent(filename, fileHash)) {
    log.info(`${filename}: unchanged, skipped`);
    return "unchanged";
  }

  const extracted = await extractDocument(text, filename, provider);
  if (!extracted.ok) log.warn(`${filename}: extraction failed, storing raw-text chunks only`);

  const items: { content: string; metadata: Record<string, unknown> }[] = [];
  if (extracted.ok) {
    for (const chunk of toChunks(extracted.data)) {
      items.push({ content: chunk.text, metadata: { ...chunk.meta } });
    }
  }
  for (const chunk of processDocument(text, filename)) {
    items.push({
      content: chunk.content,
      metadata: { type: "document", ...chunk.metadata },
    });
  }

  // Identical chunks would share a hash and be stored once, so count them
  // once too; otherwise `fileChunks` never matches and the file re-extracts.
  const unique = new Map<string, (typeof items)[number]>();
  for (const item of items) {
    if (!item.content.trim()) continue;
    unique.set(item.content + JSON.stringify(item.metadata), item);
  }

  const base = {
    source: filename,
    fileHash,
    fileChunks: unique.size,
    // false -> the next sync tries the extraction again for this version.
    extracted: extracted.ok,
  };
  const keep = new Set<string>();
  let failed = 0;
  // Hash = each chunk's own text + metadata, so distinct chunks never collide.
  const docs = await pipeline.syncDocuments(
    [...unique.values()].map((item) => ({ content: item.content, metadata: { ...base, ...item.metadata } })),
  );
  for (const doc of docs) {
    if (doc) keep.add(doc.id);
    else failed++;
  }

  if (failed > 0) {
    log.warn(`${filename}: ${failed}/${unique.size} chunks failed to embed; keeping the previous version`);
    return "partial";
  }
  const removed = await pipeline.replaceSourceVersions(filename, keep);
  const replaced = removed ? `, replaced ${removed} rows of the previous version` : "";
  if (extracted.ok) log.success(`Ingested ${filename}: ${unique.size} chunks${replaced}`);
  else log.info(`Stored ${filename} as raw text only: ${unique.size} chunks${replaced}`);
  return extracted.ok ? "stored" : "partial";
}
