/**
 * Week 4 Day 1: what an embedding captures. Embeds 20 sentences (jobs,
 * running, code, and tricky pairs: negation, numbers, dates, names) and
 * prints the 20×20 cosine similarity matrix plus the tricky pairs.
 *   npx tsx -r dotenv/config eval/embed_similarity.ts dotenv_config_path=.env.local [--provider gemini|ollama]
 * Saves eval/results/embed_similarity_<provider>.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";

export const SENTENCES: { group: string; text: string }[] = [
  { group: "job", text: "I work as a Product Engineer at TCS in Pune." },
  { group: "job", text: "My current employer is Tata Consultancy Services." },
  { group: "job", text: "I built a monitoring framework that cut unplanned downtime by 30%." },
  { group: "job", text: "During my HighRadius internship I worked on analytics and ML." },
  { group: "job", text: "I automated alert management for the platform team." },
  { group: "run", text: "I went for a 10 km run this morning." },
  { group: "run", text: "I track my runs and rides on Strava." },
  { group: "run", text: "My longest ride was almost 30 km." },
  { group: "run", text: "I ran the Pune 10K in under an hour." },
  { group: "run", text: "Running helps me clear my head after work." },
  { group: "code", text: "I write most of my code in TypeScript." },
  { group: "code", text: "digital.me is a RAG agent built with Next.js and Postgres." },
  { group: "code", text: "I use pgvector for similarity search." },
  { group: "code", text: "My GitHub has 24 public repositories." },
  { group: "code", text: "I like debugging production issues." },
  { group: "tricky", text: "I use Java." },
  { group: "tricky", text: "I don't use Java." },
  { group: "tricky", text: "I ran 5 km on 15 August 2026." },
  { group: "tricky", text: "I ran 21 km on 9 August 2026." },
  { group: "tricky", text: "I work at Google." },
];

/** Pairs worth looking at: what should be close, and what should not. */
export const PROBES: { a: number; b: number; expect: string }[] = [
  { a: 15, b: 16, expect: "opposite meaning (negation)" },
  { a: 17, b: 18, expect: "different numbers and dates" },
  { a: 0, b: 19, expect: "different employer" },
  { a: 0, b: 1, expect: "same fact, different words" },
  { a: 5, b: 8, expect: "same topic (running)" },
  { a: 10, b: 15, expect: "both about programming languages" },
  { a: 5, b: 17, expect: "both about a run, with numbers" },
];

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

export function similarityMatrix(vectors: number[][]): number[][] {
  return vectors.map((a) => vectors.map((b) => cosine(a, b)));
}

/** Mean similarity between two groups (pairs within a group skip the diagonal). */
export function groupMean(m: number[][], groups: string[], g1: string, g2: string): number {
  const xs: number[] = [];
  for (let i = 0; i < m.length; i++)
    for (let j = 0; j < m.length; j++)
      if (i !== j && groups[i] === g1 && groups[j] === g2) xs.push(m[i][j]);
  return xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
}

async function main() {
  const i = process.argv.indexOf("--provider");
  if (i !== -1) process.env.EMBEDDING_PROVIDER = process.argv[i + 1];
  const { getEmbeddingProvider, embeddingModelId } = await import("../model/providers/embeddings");
  const provider = getEmbeddingProvider();
  const texts = SENTENCES.map((s) => s.text);
  const vectors = provider.embedBatch ? await provider.embedBatch(texts) : await Promise.all(texts.map((t) => provider.embed(t)));
  const m = similarityMatrix(vectors);
  const groups = SENTENCES.map((s) => s.group);
  const model = embeddingModelId();

  // Matrix: rows and columns numbered 1–20; cells are cosine × 100.
  console.log(`\n${model} · ${vectors[0].length} dims · cosine × 100\n`);
  console.log("    " + texts.map((_, j) => String(j + 1).padStart(3)).join(""));
  m.forEach((row, r) => console.log(String(r + 1).padStart(3) + " " + row.map((x) => String(Math.round(x * 100)).padStart(3)).join("")));
  console.log("");
  texts.forEach((t, k) => console.log(`${String(k + 1).padStart(2)}. [${groups[k]}] ${t}`));

  const gs = ["job", "run", "code"];
  console.log("\nMean similarity by group:");
  for (const g1 of gs) console.log(`  ${g1.padEnd(5)} ` + gs.map((g2) => `${g2}=${groupMean(m, groups, g1, g2).toFixed(2)}`).join("  "));

  console.log("\nProbes:");
  for (const p of PROBES)
    console.log(`  ${m[p.a][p.b].toFixed(2)}  "${texts[p.a]}" vs "${texts[p.b]}"  (${p.expect})`);

  mkdirSync("eval/results", { recursive: true });
  const file = `eval/results/embed_similarity_${model.split(":")[0]}.json`;
  writeFileSync(
    file,
    JSON.stringify(
      {
        model,
        dims: vectors[0].length,
        sentences: SENTENCES,
        matrix: m.map((r) => r.map((x) => Math.round(x * 1000) / 1000)),
        probes: PROBES.map((p) => ({ ...p, a: texts[p.a], b: texts[p.b], cosine: Math.round(m[p.a][p.b] * 1000) / 1000 })),
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`\nSaved ${file}`);
}

if (process.argv[1]?.endsWith("embed_similarity.ts")) main().then(() => process.exit(0));
