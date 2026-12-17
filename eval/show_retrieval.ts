/**
 * Top-N hybrid search results for each question in eval/questions.jsonl,
 * for labelling gold_chunks. Marks results that already match a gold snippet.
 *   npx tsx -r dotenv/config eval/show_retrieval.ts dotenv_config_path=.env.local [--top 20] [--id q022] [--out eval/retrieval_top20.md]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { VectorStore } from "../memory/vector_store";
import { matchesGold, type GoldChunk } from "./gold";

// Evals measure retrieval over all of memory, as the owner sees it.
const OWNER = { viewer: "owner" as const };

interface Question {
  id: string;
  question: string;
  category: string;
  gold_chunks?: GoldChunk[];
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const top = Number(arg("top") ?? 20);
  const only = arg("id");
  const out = arg("out");
  const questions: Question[] = readFileSync("eval/questions.jsonl", "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .filter((q: Question) => !only || q.id === only);

  const store = new VectorStore();
  const lines: string[] = [];
  for (const q of questions) {
    const results = await store.search(q.question, top, OWNER);
    lines.push(`## ${q.id} [${q.category}] ${q.question}`);
    results.forEach(({ doc, score }, i) => {
      const source = String(doc.metadata.source ?? "?");
      const type = String(doc.metadata.type ?? "");
      const gold = (q.gold_chunks ?? []).some((g) => matchesGold(doc, g)) ? "★" : " ";
      const text = doc.content.replace(/\s+/g, " ").slice(0, 140);
      lines.push(`${gold} ${String(i + 1).padStart(2)}. ${score.toFixed(4)}  ${source}/${type}  ${text}`);
    });
    lines.push("");
    if (!out) console.log(lines.splice(0).join("\n"));
  }
  if (out) {
    writeFileSync(out, lines.join("\n"));
    console.log(`Wrote ${questions.length} questions to ${out}`);
  }
  await store.close?.();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
