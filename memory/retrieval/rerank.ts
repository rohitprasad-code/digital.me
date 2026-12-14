/**
 * Second retrieval stage: a cross-encoder reads the query and each chunk
 * together and scores how well the chunk answers it. Slower than vector
 * search (one model pass per pair), so it only sees the first stage's top
 * candidates. Runs locally through ONNX; the model downloads on first use.
 */
import type { Document } from "../vector_store/types";

const MODEL = process.env.RERANK_MODEL || "Xenova/bge-reranker-base";

type Loaded = {
  tokenizer: (a: string[], o: { text_pair: string[]; padding: boolean; truncation: boolean }) => unknown;
  model: (inputs: unknown) => Promise<{ logits: { data: ArrayLike<number> } }>;
};
let loading: Promise<Loaded> | null = null;

function load(): Promise<Loaded> {
  loading ??= (async () => {
    const { AutoTokenizer, AutoModelForSequenceClassification } = await import("@huggingface/transformers");
    const [tokenizer, model] = await Promise.all([
      AutoTokenizer.from_pretrained(MODEL),
      AutoModelForSequenceClassification.from_pretrained(MODEL, { dtype: "q8" }),
    ]);
    return { tokenizer, model } as unknown as Loaded;
  })();
  return loading;
}

/** Scores each (query, text) pair; higher means more relevant. */
export async function crossEncoderScores(query: string, texts: string[]): Promise<number[]> {
  if (texts.length === 0) return [];
  const { tokenizer, model } = await load();
  const inputs = tokenizer(texts.map(() => query), { text_pair: texts, padding: true, truncation: true });
  const { logits } = await model(inputs);
  return Array.from(logits.data);
}

export type Scorer = (query: string, texts: string[]) => Promise<number[]>;

/** Reorders results by cross-encoder score and keeps the best `keep`. */
export async function rerank<T extends { doc: Document; score: number }>(
  query: string,
  results: T[],
  keep: number,
  scorer: Scorer = crossEncoderScores,
): Promise<T[]> {
  const scores = await scorer(query, results.map((r) => r.doc.content));
  return results
    .map((r, i) => ({ ...r, score: scores[i] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, keep);
}

/** RERANK=on turns the second stage on; RERANK_CANDIDATES sets how many it sees (default 30). */
export function rerankCandidates(limit: number): number | null {
  if (process.env.RERANK !== "on") return null;
  const n = Number(process.env.RERANK_CANDIDATES);
  return Math.max(limit, Number.isFinite(n) && n > 0 ? n : 30);
}
