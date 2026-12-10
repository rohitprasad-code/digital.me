/**
 * Does Postgres use the HNSW index for our vector query?
 * Read-only on document_chunks; the copy without an index is a TEMP table
 * that disappears with the session.
 *   npx tsx -r dotenv/config eval/pgvector_explain.ts dotenv_config_path=.env.local
 */
import postgres from "postgres";

const plan = (rows: { "QUERY PLAN": string }[]) => rows.map((r) => r["QUERY PLAN"]).join("\n");

async function main() {
  const db = postgres((process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, ""), { max: 1 });
  // Any stored vector works as a query vector.
  const [{ e }] = await db`SELECT embedding::text AS e FROM document_chunks WHERE embedding IS NOT NULL LIMIT 1 OFFSET 7`;
  const vectorQuery = (table: string) => `
    SELECT id FROM ${table}
    WHERE metadata->>'category' IS NULL OR metadata->>'category' != 'system'
    ORDER BY embedding <=> '${e}'::vector LIMIT 10`;
  const bare = (table: string) => `SELECT id FROM ${table} ORDER BY embedding <=> '${e}'::vector LIMIT 10`;
  const explain = async (label: string, sql: string) => {
    const rows = await db.unsafe(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) ${sql}`);
    console.log(`\n=== ${label} ===\n${plan(rows as never)}`);
  };

  await db.begin(async (tx) => {
    const t = tx as unknown as typeof db;
    const [{ n }] = await t`SELECT count(*)::int AS n FROM document_chunks`;
    console.log(`rows: ${n}`);
    const ex = async (label: string, sql: string) => {
      const rows = await t.unsafe(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) ${sql}`);
      console.log(`\n=== ${label} ===\n${plan(rows as never)}`);
    };
    await ex("app query (filter + order by distance), default planner", vectorQuery("document_chunks"));
    await ex("bare ORDER BY distance LIMIT 10, default planner", bare("document_chunks"));
    await t`SET LOCAL enable_seqscan = off`;
    await ex("bare query, seq scan discouraged", bare("document_chunks"));
    await ex("app query, seq scan discouraged", vectorQuery("document_chunks"));
    await t`SET LOCAL enable_seqscan = on`;
    await t`CREATE TEMP TABLE chunks_noindex ON COMMIT DROP AS SELECT * FROM document_chunks`;
    await ex("copy with no index", bare("chunks_noindex"));
  });
  void explain;
  await db.end();
}

main().then(() => process.exit(0));
