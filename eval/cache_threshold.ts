/**
 * Picks the semantic-cache threshold: embeds each pair in
 * eval/cache_pairs.jsonl with the configured embedder, then reports the
 * lowest threshold with zero false hits (lookalike pairs that would share an
 * answer) and how many true paraphrases it still catches.
 *
 *   npx tsx -r dotenv/config eval/cache_threshold.ts dotenv_config_path=.env.local
 */
import { readFileSync } from "fs";
import path from "path";
import { cosine } from "../memory/answer_cache";
import { embeddingModelId, getEmbeddingProvider } from "../model/providers/embeddings";

interface Pair { a: string; b: string; same: boolean }

export function pickThreshold(scored: { sim: number; same: boolean }[], step = 0.005) {
  const maxFalse = Math.max(...scored.filter((p) => !p.same).map((p) => p.sim));
  const threshold = Math.ceil((maxFalse + 1e-9) / step) * step;
  const caught = scored.filter((p) => p.same && p.sim >= threshold).length;
  return { maxFalse, threshold: +threshold.toFixed(3), caught, of: scored.filter((p) => p.same).length };
}

async function main() {
  const pairs: Pair[] = readFileSync(path.join("eval", "cache_pairs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const embedder = getEmbeddingProvider();
  const texts = pairs.flatMap((p) => [p.a, p.b]);
  const vecs = embedder.embedBatch ? await embedder.embedBatch(texts) : await Promise.all(texts.map((t) => embedder.embed(t)));
  const scored = pairs.map((p, i) => ({ ...p, sim: cosine(vecs[2 * i], vecs[2 * i + 1]) }));
  console.log(`embedder ${embeddingModelId()}`);
  for (const p of [...scored].sort((x, y) => y.sim - x.sim)) {
    console.log(`${p.sim.toFixed(4)}  ${p.same ? "same     " : "different"}  ${p.a}  |  ${p.b}`);
  }
  const pick = pickThreshold(scored);
  console.log(`highest lookalike: ${pick.maxFalse.toFixed(4)} -> threshold ${pick.threshold}: catches ${pick.caught}/${pick.of} paraphrases with 0 false hits`);
  for (const t of [0.9, 0.95, 0.97]) {
    const fh = scored.filter((p) => !p.same && p.sim >= t).length;
    const c = scored.filter((p) => p.same && p.sim >= t).length;
    console.log(`at ${t}: ${c}/10 paraphrases hit, ${fh} false hits`);
  }
}

if (process.argv[1]?.endsWith("cache_threshold.ts")) main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
