/**
 * Answer cache: a stored answer is returned for the same question (exact
 * match on the normalised text) or, in semantic mode, for a question whose
 * embedding is close enough (cosine >= ANSWER_CACHE_THRESHOLD).
 *
 * Every entry is tied to the mode, the viewer, the prompt version and the
 * index version, so a new prompt, a different audience or any change to the
 * stored chunks (ingest, approved facts, uploads, deletes) misses. Stale rows
 * are removed the next time an answer is stored.
 *
 * Only self-contained questions about static memory are cached: no follow-ups,
 * no live tools, nothing relative to today's date.
 *
 * ANSWER_CACHE=exact (default) | semantic | off. Needs Postgres with pgvector.
 */
import crypto from "crypto";
import postgres from "postgres";
import { logger } from "../utils/logger";

export type CacheMode = "off" | "exact" | "semantic";

export function cacheMode(env: Record<string, string | undefined> = process.env): CacheMode {
  const v = (env.ANSWER_CACHE ?? "exact").toLowerCase();
  if (["off", "false", "0", "no"].includes(v)) return "off";
  return v === "semantic" ? "semantic" : "exact";
}

/**
 * From eval/cache_pairs.jsonl with gemini-embedding-001: the closest lookalike
 * pair ("which reranker did you try" vs "use in production") scored 0.907, and
 * 8 of 10 true paraphrases scored lower than that. 0.92 is one step above it:
 * no false hits on the set, 1 of 10 paraphrases caught. The two groups overlap,
 * so semantic matching is opt-in and exact matching is the default.
 */
export const DEFAULT_THRESHOLD = 0.92;

export function cacheThreshold(env: Record<string, string | undefined> = process.env): number {
  const t = Number(env.ANSWER_CACHE_THRESHOLD);
  return t > 0 && t <= 1 ? t : DEFAULT_THRESHOLD;
}

// Questions whose answer depends on when they're asked. "Last run" today is
// not last run next week, and no index change marks that.
const TIME_WORDS =
  /\b(today|tonight|yesterday|tomorrow|latest|recent(ly)?|last|this (week|month|year|morning|evening)|past (week|month|year|\d+ days?)|ago|how old|age|so far|lately|upcoming|next|streak)\b/i;

export function isTimeSensitive(question: string): boolean {
  return TIME_WORDS.test(question);
}

export interface Eligibility {
  turns: number;
  category: string;
  agentServers: string[];
  question: string;
}

/** Why a question may not use the cache, or null when it may. */
export function skipReason({ turns, category, agentServers, question }: Eligibility): string | null {
  if (turns !== 1) return "follow-up";
  if (category !== "static") return `route ${category}`;
  if (agentServers.length) return "live tools";
  if (isTimeSensitive(question)) return "time-sensitive";
  return null;
}

export function normalizeQuestion(q: string): string {
  return q
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface CacheScope {
  mode: string;
  viewer: string;
  promptVersion: string;
  indexVersion: string;
}

export function exactKey(question: string, scope: CacheScope): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([normalizeQuestion(question), scope.mode, scope.viewer, scope.promptVersion, scope.indexVersion]))
    .digest("hex");
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface CachedAnswer {
  answer: string;
  sources: unknown;
  model: string;
  question: string;
  kind: "exact" | "semantic";
  similarity: number;
}

let sql: postgres.Sql | null = null;
let ready: Promise<void> | null = null;

function db(): postgres.Sql | null {
  const url = (process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, "");
  if (!url || process.env.VECTOR_STORE === "qdrant") return null;
  if (!sql) {
    sql = postgres(url, {
      ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : "require",
      max: 3,
      idle_timeout: Number(process.env.DB_IDLE_TIMEOUT_S) || 240,
      onnotice: () => {},
    });
  }
  return sql;
}

async function ensureTable(d: postgres.Sql, dim: number): Promise<void> {
  ready ??= (async () => {
    await d`CREATE EXTENSION IF NOT EXISTS vector`;
    await d.unsafe(`
      CREATE TABLE IF NOT EXISTS answer_cache (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        key TEXT UNIQUE NOT NULL,
        question TEXT NOT NULL,
        embedding VECTOR(${dim}),
        answer TEXT NOT NULL,
        sources JSONB NOT NULL DEFAULT '[]',
        model TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL,
        viewer TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        index_version TEXT NOT NULL,
        hits INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

let versionMemo: { at: number; value: string } | null = null;

/**
 * Changes whenever stored chunks change: row count plus the newest update
 * time. Memoised for a few seconds so a burst of requests costs one query.
 */
export async function indexVersion(): Promise<string | null> {
  const d = db();
  if (!d) return null;
  if (versionMemo && Date.now() - versionMemo.at < 5000) return versionMemo.value;
  const [row] = await d`SELECT count(*)::int AS n, coalesce(max(last_updated_at), 'epoch')::text AS t FROM document_chunks`;
  const value = `${row.n}@${row.t}`;
  versionMemo = { at: Date.now(), value };
  return value;
}

/** Same normalised question, same scope. Needs no embedding. */
export async function lookupExact(question: string, scope: CacheScope): Promise<CachedAnswer | null> {
  const d = db();
  if (!d) return null;
  const [row] = await d`
    UPDATE answer_cache SET hits = hits + 1 WHERE key = ${exactKey(question, scope)}
    RETURNING question, answer, sources, model`.catch(() => []);
  return row ? { question: row.question, answer: row.answer, sources: row.sources, model: row.model, kind: "exact", similarity: 1 } : null;
}

/** Nearest cached question in the same scope, if at least `threshold` similar. */
export async function lookupSimilar(embedding: number[], scope: CacheScope, threshold = cacheThreshold()): Promise<CachedAnswer | null> {
  const d = db();
  if (!d) return null;
  const vec = `[${embedding.join(",")}]`;
  const [near] = await d`
    SELECT id, question, answer, sources, model, 1 - (embedding <=> ${vec}::vector) AS similarity
    FROM answer_cache
    WHERE mode = ${scope.mode} AND viewer = ${scope.viewer}
      AND prompt_version = ${scope.promptVersion} AND index_version = ${scope.indexVersion}
    ORDER BY embedding <=> ${vec}::vector
    LIMIT 1`.catch(() => []);
  if (!near || Number(near.similarity) < threshold) return null;
  await d`UPDATE answer_cache SET hits = hits + 1 WHERE id = ${near.id}`.catch(() => {});
  return { question: near.question, answer: near.answer, sources: near.sources, model: near.model, kind: "semantic", similarity: Number(near.similarity) };
}

export async function store(
  question: string,
  embedding: number[] | null,
  scope: CacheScope,
  entry: { answer: string; sources: unknown; model: string },
): Promise<void> {
  const d = db();
  if (!d || cacheMode() === "off" || !embedding) return;
  try {
    await ensureTable(d, embedding.length);
    // Entries from an older template or index can never match again. Other
    // modes and variants of the same template can, so they stay.
    const template = scope.promptVersion.split(/[+#]/)[0];
    await d`DELETE FROM answer_cache WHERE split_part(split_part(prompt_version, '#', 1), '+', 1) <> ${template} OR index_version <> ${scope.indexVersion}`;
    await d`
      INSERT INTO answer_cache (key, question, embedding, answer, sources, model, mode, viewer, prompt_version, index_version)
      VALUES (${exactKey(question, scope)}, ${question}, ${`[${embedding.join(",")}]`}::vector, ${entry.answer},
              ${d.json(entry.sources as postgres.JSONValue)}, ${entry.model}, ${scope.mode}, ${scope.viewer},
              ${scope.promptVersion}, ${scope.indexVersion})
      ON CONFLICT (key) DO NOTHING`;
  } catch (e) {
    logger.warn(`Cache /store failed: ${String(e).slice(0, 160)}`);
  }
}

/** Removes every entry; returns how many. Called after ingestion. */
export async function clearAnswerCache(): Promise<number> {
  const d = db();
  if (!d) return 0;
  try {
    const r = await d`DELETE FROM answer_cache`;
    versionMemo = null;
    return r.count;
  } catch {
    return 0; // no table yet
  }
}
