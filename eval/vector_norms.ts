/**
 * Week 4 Day 2: are the stored vectors normalized, and does the query use the
 * HNSW index? Reads up to 100 stored embeddings, prints their L2 lengths, and
 * EXPLAINs the vector search with the same operator the app uses.
 *   npx tsx -r dotenv/config eval/vector_norms.ts dotenv_config_path=.env.local
 */
import postgres from "postgres";

export function l2norm(v: number[]): number {
  return Math.sqrt(v.reduce((s, x) => s + x * x, 0));
}

export function dot(a: number[], b: number[]): number {
  return a.reduce((s, x, i) => s + x * b[i], 0);
}

export function normalize(v: number[]): number[] {
  const n = l2norm(v);
  return n ? v.map((x) => x / n) : v;
}

/** Indexes of `docs` ordered best first by a score function. */
export function rankBy(query: number[], docs: number[][], score: (a: number[], b: number[]) => number): number[] {
  return docs.map((d, i) => [score(query, d), i] as const).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
}

async function main() {
  const db = postgres((process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, ""), { max: 1 });
  const rows = await db`SELECT embedding::text AS e, metadata->>'_embeddedBy' AS model FROM document_chunks WHERE embedding IS NOT NULL LIMIT 100`;
  const norms = rows.map((r) => l2norm(JSON.parse(r.e)));
  const sorted = [...norms].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  console.log(`${rows.length} vectors (${[...new Set(rows.map((r) => r.model))].join(", ")}), ${JSON.parse(rows[0].e).length} dims`);
  console.log(`L2 length: min ${sorted[0].toFixed(4)}  median ${q(0.5).toFixed(4)}  max ${sorted[sorted.length - 1].toFixed(4)}`);
  const unit = norms.filter((n) => Math.abs(n - 1) < 0.01).length;
  console.log(`within 1% of length 1: ${unit}/${norms.length}`);

  const idx = await db`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'document_chunks' AND indexdef ILIKE '%embedding%'`;
  console.log("\nIndexes on embedding:");
  for (const r of idx) console.log(`  ${r.indexname}: ${r.indexdef}`);

  const probe = JSON.parse(rows[0].e);
  const vec = JSON.stringify(probe);
  // The app's shape: ORDER BY inside a window function, in a CTE with filters.
  const app = await db.unsafe(
    `EXPLAIN SELECT id, row_number() OVER (ORDER BY embedding <=> '${vec}'::vector) AS rank
     FROM document_chunks ORDER BY embedding <=> '${vec}'::vector LIMIT 40`,
  );
  // The shape HNSW is built for: plain ORDER BY distance LIMIT k.
  const plain = await db.unsafe(`EXPLAIN SELECT id FROM document_chunks ORDER BY embedding <=> '${vec}'::vector LIMIT 40`);
  // Same, with sequential scans discouraged, to see whether the planner can use the index at all.
  await db.unsafe("SET enable_seqscan = off");
  const forced = await db.unsafe(`EXPLAIN SELECT id FROM document_chunks ORDER BY embedding <=> '${vec}'::vector LIMIT 40`);
  const plan = (r: { "QUERY PLAN": string }[]) => r.map((x) => "  " + x["QUERY PLAN"]).join("\n");
  console.log("\nApp-shaped query:\n" + plan(app as never));
  console.log("\nPlain ORDER BY ... LIMIT:\n" + plan(plain as never));
  console.log("\nPlain, seqscan off:\n" + plan(forced as never));
  await db.end();
}

if (process.argv[1]?.endsWith("vector_norms.ts")) main().then(() => process.exit(0));
