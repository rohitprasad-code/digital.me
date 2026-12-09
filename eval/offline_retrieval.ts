/**
 * Offline retrieval experiments (Week 4 Days 3–4). Loads the stored chunks,
 * optionally re-chunks the resume's raw text at a given size, embeds the
 * corpus and the questions with the chosen model IN MEMORY (the database is
 * never written), and scores vector-only top-10 retrieval against the gold
 * chunks.
 *   npx tsx -r dotenv/config eval/offline_retrieval.ts dotenv_config_path=.env.local \
 *     --model gemini|ollama:<model> [--prefix nomic|mxbai] [--chunk <tokens>] [--raw-only] [--name <run>]
 * --raw-only drops the resume's LLM-extracted chunks, so chunk size is measured on its own.
 * Embeddings are cached in eval/results/.embed_cache/ so reruns cost nothing.
 * Saves eval/results/offline/<name>.json.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { matchesGold, type GoldChunk } from "./gold";
import { mean, recallAt, reciprocalRank } from "./metrics";
import { cosine } from "./embed_similarity";

/** Task prefixes some models were trained with; without them quality drops quietly. */
export const PREFIXES: Record<string, { query: string; doc: string }> = {
  nomic: { query: "search_query: ", doc: "search_document: " },
  mxbai: { query: "Represent this sentence for searching relevant passages: ", doc: "" },
};

export interface Doc {
  content: string;
  metadata: Record<string, unknown>;
}

/**
 * Replaces the resume's raw structure-aware chunks (type "document") with a
 * re-chunk of its text at `maxChunkTokens`. The LLM-extracted chunks stay.
 */
export function rechunkResume(
  docs: Doc[],
  resumeText: string,
  maxChunkTokens: number,
  chunk: (text: string, max: number) => { content: string; metadata: Record<string, unknown> }[],
): Doc[] {
  const kept = docs.filter((d) => !(d.metadata.source === "resume.pdf" && d.metadata.type === "document"));
  const fresh = chunk(resumeText, maxChunkTokens).map((c) => ({
    content: c.content,
    metadata: { ...c.metadata, source: "resume.pdf", type: "document" },
  }));
  return [...kept, ...fresh];
}

export function topK(query: number[], vectors: number[][], k: number): number[] {
  return vectors
    .map((v, i) => [cosine(query, v), i] as const)
    .sort((a, b) => b[0] - a[0])
    .slice(0, k)
    .map(([, i]) => i);
}

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i === -1 ? undefined : process.argv[i + 1];
};

async function embedOllama(model: string, texts: string[]): Promise<number[][]> {
  const host = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const res = await fetch(`${host}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, input: texts.slice(i, i + 32), truncate: true }),
    });
    if (!res.ok) throw new Error(`ollama ${model}: ${res.status} ${await res.text()}`);
    out.push(...((await res.json()) as { embeddings: number[][] }).embeddings);
  }
  return out;
}

async function embedGemini(texts: string[]): Promise<number[][]> {
  process.env.EMBEDDING_PROVIDER = "gemini";
  const { getEmbeddingProvider } = await import("../model/providers/embeddings");
  const { withBackoff } = await import("./run");
  const p = getEmbeddingProvider();
  const out: number[][] = [];
  // Small batches with retries: the free tier counts every text against a per-minute quota.
  for (let i = 0; i < texts.length; i += 16)
    out.push(...(await withBackoff(() => p.embedBatch!(texts.slice(i, i + 16)), [65_000, 65_000, 120_000])));
  return out;
}

const CACHE_DIR = "eval/results/.embed_cache";
const cacheFile = (model: string) => `${CACHE_DIR}/${model.replace(/[^a-z0-9.-]/gi, "_")}.json`;
const hashOf = (t: string) => createHash("sha1").update(t).digest("hex");

function seedCache(model: string, pairs: [string, number[]][]) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = cacheFile(model);
  const cache: Record<string, number[]> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  for (const [text, v] of pairs) cache[hashOf(text)] ??= v;
  writeFileSync(file, JSON.stringify(cache));
}

/** Embeds with a per-model disk cache keyed by text hash. */
async function embedCached(model: string, texts: string[]): Promise<{ vectors: number[][]; ms: number; fresh: number }> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = cacheFile(model);
  const cache: Record<string, number[]> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const key = hashOf;
  const missing = [...new Set(texts.filter((t) => !cache[key(t)]))];
  const t0 = Date.now();
  if (missing.length) {
    const vecs = model === "gemini" ? await embedGemini(missing) : await embedOllama(model.replace(/^ollama:/, ""), missing);
    missing.forEach((t, i) => (cache[key(t)] = vecs[i]));
    writeFileSync(file, JSON.stringify(cache));
  }
  return { vectors: texts.map((t) => cache[key(t)]), ms: Date.now() - t0, fresh: missing.length };
}

async function main() {
  const model = arg("--model") ?? "gemini";
  const prefix = arg("--prefix") ? PREFIXES[arg("--prefix")!] : { query: "", doc: "" };
  const chunkSize = arg("--chunk") ? Number(arg("--chunk")) : undefined;
  const rawOnly = process.argv.includes("--raw-only");
  const overlap = arg("--overlap") ? Number(arg("--overlap")) : undefined;
  const boundaryOverlap = process.argv.includes("--boundary-overlap");
  const withCtx = process.argv.includes("--context");
  const name = arg("--name") ?? `${model.replace(/[:/]/g, "-")}${arg("--prefix") ? "-prefix" : ""}${rawOnly ? "-raw" : ""}${chunkSize ? `-c${chunkSize}` : ""}${overlap !== undefined ? `-o${overlap}` : ""}${boundaryOverlap ? "-bo" : ""}${withCtx ? "-ctx" : ""}`;

  const postgres = (await import("postgres")).default;
  const db = postgres((process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, ""), { max: 1 });
  const rows = await db`SELECT content, metadata, embedding::text AS e FROM document_chunks WHERE coalesce(metadata->>'category','') <> 'system'`;
  await db.end();
  // The stored vectors are Gemini's: seed its cache so only new texts cost API calls.
  if (model === "gemini") seedCache("gemini", rows.map((r) => [r.content as string, JSON.parse(r.e as string) as number[]]));
  let docs: Doc[] = rows.map((r) => ({ content: r.content, metadata: r.metadata }));

  if (chunkSize) {
    const { PDFParse } = await import("pdf-parse");
    const { processDocument } = await import("../memory/data_processing");
    const { text } = await new PDFParse({ data: readFileSync("public/documents/resume.pdf") }).getText();
    docs = rechunkResume(docs, text, chunkSize, (t, max) =>
      processDocument(t, "resume.pdf", { maxChunkTokens: max, ...(overlap !== undefined && { overlapTokens: overlap }), boundaryOverlap }).map((c) => ({ content: c.content, metadata: { ...c.metadata } })),
    );
  }

  if (rawOnly) docs = docs.filter((d) => !(d.metadata.source === "resume.pdf" && d.metadata.type !== "document"));

  const questions = readFileSync("eval/questions.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((q: { gold_chunks?: GoldChunk[] }) => q.gold_chunks?.length);

  const { withContext } = await import("../memory/data_processing/context_line");
  const docEmb = await embedCached(model, docs.map((d) => prefix.doc + (withCtx ? withContext(d.content, d.metadata) : d.content)));
  const qEmb = await embedCached(model, questions.map((q: { question: string }) => prefix.query + q.question));

  const per = questions.map((q: { id: string; category: string; gold_chunks: GoldChunk[] }, i: number) => {
    const top = topK(qEmb.vectors[i], docEmb.vectors, 10);
    const hits = top.map((d) => q.gold_chunks.flatMap((g, gi) => (matchesGold(docs[d] as never, g) ? [gi] : [])));
    const resume = q.gold_chunks.some((g) => g.source === "resume.pdf");
    return { id: q.id, category: q.category, resume, r5: recallAt(hits, q.gold_chunks.length, 5), r10: recallAt(hits, q.gold_chunks.length, 10), rr: reciprocalRank(hits) };
  });
  const resumeRaw = docs.filter((d) => d.metadata.source === "resume.pdf" && d.metadata.type === "document");
  const summary = {
    name, model, prefix: arg("--prefix") ?? null, chunkSize: chunkSize ?? "stored (512)", overlap: overlap ?? 64, boundaryOverlap, context: withCtx,
    dims: docEmb.vectors[0].length, corpus: docs.length, resumeRawChunks: resumeRaw.length, questions: per.length,
    recall5: mean(per.map((p) => p.r5)), recall10: mean(per.map((p) => p.r10)), mrr: mean(per.map((p) => p.rr)),
    resumeQuestions: per.filter((p) => p.resume).length,
    resumeRecall5: mean(per.filter((p) => p.resume).map((p) => p.r5)),
    resumeMrr: mean(per.filter((p) => p.resume).map((p) => p.rr)),
    embedMs: docEmb.ms + qEmb.ms, embeddedNow: docEmb.fresh + qEmb.fresh,
  };
  console.log(JSON.stringify(summary));
  mkdirSync("eval/results/offline", { recursive: true });
  writeFileSync(`eval/results/offline/${name}.json`, JSON.stringify({ ...summary, perQuestion: per }, null, 2) + "\n");
}

if (process.argv[1]?.endsWith("offline_retrieval.ts")) main().then(() => process.exit(0));
