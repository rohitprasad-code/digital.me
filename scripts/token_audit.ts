/**
 * Run:
 *   npx tsx -r dotenv/config scripts/token_audit.ts dotenv_config_path=.env.local
 *
 *   - `npx tsx` runs this TypeScript file directly (no build step).
 *   - `-r dotenv/config` + `dotenv_config_path=.env.local` loads .env.local first,
 *     so DATABASE_URL points at Neon Postgres (without it, the local JSON store is used).
 *
 * What it does (read-only, nothing is modified):
 *   - Loads every stored chunk from the VectorStore.
 *   - Compares the old estimate (words / 0.75) with real cl100k_base token counts.
 *   - Prints, per source: chunk count, avg estimate, avg real, real/estimate ratio,
 *     and how many chunks exceed 512 (chunk target) and 2048 (embedder limit).
 *   - Prints the 5 biggest chunks by real token count.
 *
 * Use it after changing the chunker or re-ingesting, to confirm chunk sizes and
 * that nothing exceeds the embedder limit (where text would be silently cut off).
 */
import { getEncoding } from "js-tiktoken";
import { VectorStore } from "../memory/vector_store";

const CHUNK_TARGET = 512; // DEFAULT_CHUNKING_CONFIG.maxTokens
const EMBEDDER_LIMIT = 2048; // gemini-embedding-001 & nomic-embed-text (Ollama default ctx)

const estimate = (t: string) => {
  const s = t.trim();
  return s ? Math.ceil(s.split(/\s+/).length / 0.75) : 0;
};

async function main() {
  const enc = getEncoding("cl100k_base");
  const store = new VectorStore();
  const docs = await store.getAllDocuments();

  const rows = docs.map((d) => {
    const est = estimate(d.content);
    const real = enc.encode(d.content).length;
    const source = String(d.metadata?.source ?? d.metadata?.type ?? d.filePath ?? "unknown");
    return { id: d.id, source, est, real, ratio: est ? real / est : 0 };
  });

  const bySource = new Map<string, typeof rows>();
  for (const r of rows) bySource.set(r.source, [...(bySource.get(r.source) ?? []), r]);

  console.table(
    [...bySource.entries()].map(([source, rs]) => ({
      source,
      chunks: rs.length,
      avgEstimate: Math.round(rs.reduce((a, r) => a + r.est, 0) / rs.length),
      avgReal: Math.round(rs.reduce((a, r) => a + r.real, 0) / rs.length),
      "real/est": +(rs.reduce((a, r) => a + r.ratio, 0) / rs.length).toFixed(2),
      [`>${CHUNK_TARGET}`]: rs.filter((r) => r.real > CHUNK_TARGET).length,
      [`>${EMBEDDER_LIMIT}`]: rs.filter((r) => r.real > EMBEDDER_LIMIT).length,
    })),
  );

  const biggest = rows.sort((a, b) => b.real - a.real).slice(0, 5);
  console.log("\nBiggest chunks:");
  console.table(biggest.map(({ id, source, est, real }) => ({ id, source, est, real })));
  await store.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
