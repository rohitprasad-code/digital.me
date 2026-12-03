/**
 * Checks every gold_chunks snippet in eval/questions.jsonl against the live
 * store: each must match at least one chunk, or the question can never score.
 *   npx tsx -r dotenv/config eval/check_gold.ts dotenv_config_path=.env.local
 */
import { readFileSync } from "node:fs";
import { VectorStore } from "../memory/vector_store";
import { matchesGold, type GoldChunk } from "./gold";

async function main() {
  const questions: { id: string; gold_chunks?: GoldChunk[] }[] = readFileSync("eval/questions.jsonl", "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  const store = new VectorStore();
  const docs = await store.getAllDocuments();
  let missing = 0;
  let labelled = 0;
  for (const q of questions) {
    for (const g of q.gold_chunks ?? []) {
      labelled++;
      const hits = docs.filter((d) => matchesGold(d, g)).length;
      if (hits === 0) {
        missing++;
        console.log(`MISSING  ${q.id}  ${g.source}: "${g.snippet}"`);
      }
    }
  }
  const empty = questions.filter((q) => (q.gold_chunks ?? []).length === 0).map((q) => q.id);
  console.log(`${docs.length} chunks in store · ${labelled} gold snippets · ${missing} missing`);
  console.log(`empty gold sets (${empty.length}): ${empty.join(", ")}`);
  await store.close?.();
  process.exit(missing ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
