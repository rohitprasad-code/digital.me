/**
 * Exact scan vs HNSW vs IVFFlat on 50k vectors. Runs against a
 * local throwaway pgvector (BENCH_URL), never production. The vectors are the
 * real stored chunks copied with Gaussian noise, so they cluster like real data.
 *   BENCH_URL=postgres://postgres:bench@127.0.0.1:55432/postgres \
 *   npx tsx -r dotenv/config eval/ann_bench.ts dotenv_config_path=.env.local [--n 50000]
 */
import postgres from "postgres";
import { writeFileSync, mkdirSync } from "node:fs";

/** Fraction of the exact top-k that the approximate top-k found. */
export function overlapRecall(exact: number[], approx: number[]): number {
  if (exact.length === 0) return 1;
  const a = new Set(approx);
  return exact.filter((id) => a.has(id)).length / exact.length;
}

export function gaussian(rand: () => number): number {
  const u = 1 - rand(), v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Small seeded PRNG (mulberry32), so runs are repeatable. */
export function seeded(seed: number): () => number {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const arg = (n: string) => { const i = process.argv.indexOf(n); return i === -1 ? undefined : process.argv[i + 1]; };

async function main() {
  const N = Number(arg("--n") ?? 50000), Q = 100, K = 10;
  const prod = postgres((process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, ""), { max: 1 });
  const base = (await prod`SELECT embedding::text AS e FROM document_chunks WHERE embedding IS NOT NULL`).map((r) => JSON.parse(r.e as string) as number[]);
  await prod.end();
  const dims = base[0].length;
  // Noise per dimension relative to the vectors' own spread, so copies stay near their source.
  const sd = Math.sqrt(base.flat().reduce((s, x) => s + x * x, 0) / (base.length * dims));
  const rand = seeded(42);
  const noisy = () => base[Math.floor(rand() * base.length)].map((x) => x + gaussian(rand) * sd * 0.5);

  const db = postgres(process.env.BENCH_URL!, { max: 1, onnotice: () => {} });
  await db`CREATE EXTENSION IF NOT EXISTS vector`;
  await db.unsafe(`DROP TABLE IF EXISTS bench; CREATE TABLE bench (id int PRIMARY KEY, embedding vector(${dims}))`);
  let t0 = Date.now();
  for (let i = 0; i < N; i += 1000) {
    const rows = Array.from({ length: Math.min(1000, N - i) }, (_, j) => ({ id: i + j, embedding: JSON.stringify(noisy()) }));
    await db`INSERT INTO bench ${db(rows, "id", "embedding")}`;
  }
  console.log(`inserted ${N} x ${dims} in ${Date.now() - t0} ms`);
  const queries = Array.from({ length: Q }, () => JSON.stringify(noisy()));

  const run = async (setup: string[]) => {
    const ids: number[][] = [];
    const ms: number[] = [];
    await db.begin(async (tx) => {
      for (const s of setup) await tx.unsafe(s);
      for (const q of queries) {
        const s = performance.now();
        const r = await tx.unsafe(`SELECT id FROM bench ORDER BY embedding <=> $1::vector LIMIT ${K}`, [q]);
        ms.push(performance.now() - s);
        ids.push(r.map((x) => x.id as number));
      }
    });
    ms.sort((a, b) => a - b);
    return { ids, p50: ms[Math.floor(ms.length / 2)], p95: ms[Math.floor(ms.length * 0.95)] };
  };
  const results: Record<string, unknown>[] = [];
  const report = (name: string, r: { ids: number[][]; p50: number; p95: number }, exact: number[][], extra = {}) => {
    const recall = r.ids.reduce((s, ids, i) => s + overlapRecall(exact[i], ids), 0) / r.ids.length;
    const row = { name, recall10: +recall.toFixed(3), p50ms: +r.p50.toFixed(2), p95ms: +r.p95.toFixed(2), ...extra };
    results.push(row);
    console.log(JSON.stringify(row));
  };

  const exact = await run(["SET LOCAL enable_indexscan = off"]);
  report("exact (seq scan)", exact, exact.ids);

  await db`SET maintenance_work_mem = '512MB'`;
  t0 = Date.now();
  await db`CREATE INDEX bench_hnsw ON bench USING hnsw (embedding vector_cosine_ops)`;
  const hnswBuild = Date.now() - t0;
  const [{ hsize }] = await db`SELECT pg_size_pretty(pg_relation_size('bench_hnsw')) AS hsize`;
  for (const ef of [10, 40, 100]) report(`hnsw m=16 efc=64 ef_search=${ef}`, await run([`SET LOCAL hnsw.ef_search = ${ef}`]), exact.ids, { buildMs: hnswBuild, size: hsize });
  await db`DROP INDEX bench_hnsw`;

  const lists = Math.round(Math.sqrt(N));
  t0 = Date.now();
  await db.unsafe(`CREATE INDEX bench_ivf ON bench USING ivfflat (embedding vector_cosine_ops) WITH (lists = ${lists})`);
  const ivfBuild = Date.now() - t0;
  const [{ isize }] = await db`SELECT pg_size_pretty(pg_relation_size('bench_ivf')) AS isize`;
  for (const p of [1, 5, 10, 20]) report(`ivfflat lists=${lists} probes=${p}`, await run([`SET LOCAL ivfflat.probes = ${p}`]), exact.ids, { buildMs: ivfBuild, size: isize });

  // IVFFlat's centroids are fixed at build time: add 50% more data from a
  // shifted distribution and see recall fall, without rebuilding.
  const shift = noisy().map((x) => x * 0.3);
  for (let i = N; i < N * 1.5; i += 1000) {
    const rows = Array.from({ length: Math.min(1000, N * 1.5 - i) }, (_, j) => ({ id: i + j, embedding: JSON.stringify(noisy().map((x, d) => x + shift[d])) }));
    await db`INSERT INTO bench ${db(rows, "id", "embedding")}`;
  }
  const exact2 = await run(["SET LOCAL enable_indexscan = off"]);
  report("after +50% shifted inserts: exact", exact2, exact2.ids);
  report(`after inserts: ivfflat probes=10 (stale centroids)`, await run(["SET LOCAL ivfflat.probes = 10"]), exact2.ids);
  await db`REINDEX INDEX bench_ivf`;
  report(`after REINDEX: ivfflat probes=10`, await run(["SET LOCAL ivfflat.probes = 10"]), exact2.ids);

  await db`DROP TABLE bench`;
  await db.end();
  mkdirSync("eval/results", { recursive: true });
  writeFileSync("eval/results/ann_bench.json", JSON.stringify({ n: N, dims, queries: Q, k: K, results }, null, 2) + "\n");
}

if (process.argv[1]?.endsWith("ann_bench.ts")) main().then(() => process.exit(0));
