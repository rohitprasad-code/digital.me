/**
 * Retrieval baseline: top 10 hybrid search results per question, scored
 * against the gold chunks. Prints recall@5, recall@10, precision@5 and MRR per
 * category and overall, and saves everything to eval/results/<name>.json.
 *   npx tsx -r dotenv/config eval/retrieval.ts dotenv_config_path=.env.local [--name baseline]
 * Questions without gold chunks (nothing in my data answers them) are skipped.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { VectorStore } from "../memory/vector_store";
import { rewriteStandalone, type Turn } from "../memory/retrieval/rewrite";
import { matchesGold, type GoldChunk } from "./gold";
import { mean, precisionAt, recallAt, reciprocalRank } from "./metrics";

// Evals measure retrieval over all of memory, as the owner sees it.
const OWNER = { viewer: "owner" as const };

interface Question {
  id: string;
  question: string;
  category: string;
  gold_chunks?: GoldChunk[];
  history?: Turn[];
}

interface Row {
  id: string;
  category: string;
  question: string;
  gold: number;
  recall5: number;
  recall10: number;
  precision5: number;
  rr: number;
  firstHitRank: number | null;
  missed: string[];
}

const K = 10;
const i = process.argv.indexOf("--name");
const name = i === -1 ? "baseline" : process.argv[i + 1];
const argOf = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
// --set followups scores eval/followups.jsonl (questions with chat history).
// --query raw|rewrite|concat: search with the last message alone, with the
// standalone rewrite, or with the earlier user turns prepended.
const setFile = `eval/${argOf("--set") ?? "questions"}.jsonl`;
const queryMode = argOf("--query") ?? "raw";
let rewriteMs = 0;

async function searchQuery(q: Question): Promise<string> {
  if (!q.history?.length || queryMode === "raw") return q.question;
  const turns: Turn[] = [...q.history, { role: "user", content: q.question }];
  if (queryMode === "concat") return turns.filter((t) => t.role === "user").map((t) => t.content).join(" ");
  const t = Date.now();
  const out = await rewriteStandalone(turns);
  rewriteMs += Date.now() - t;
  console.log(`  ${q.id} rewrite: ${out}`);
  return out;
}

async function main() {
  const questions: Question[] = readFileSync(setFile, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const scored = questions.filter((q) => q.gold_chunks?.length);

  const store = new VectorStore();
  const rows: Row[] = [];
  for (const q of scored) {
    const gold = q.gold_chunks!;
    const results = await store.search(await searchQuery(q), K, OWNER);
    const hits = results.map(({ doc }) => gold.flatMap((g, gi) => (matchesGold(doc, g) ? [gi] : [])));
    const firstHit = hits.findIndex((h) => h.length > 0);
    rows.push({
      id: q.id,
      category: q.category,
      question: q.question,
      gold: gold.length,
      recall5: recallAt(hits, gold.length, 5),
      recall10: recallAt(hits, gold.length, 10),
      precision5: precisionAt(hits, 5),
      rr: reciprocalRank(hits),
      firstHitRank: firstHit === -1 ? null : firstHit + 1,
      missed: gold.filter((_, gi) => !hits.flat().includes(gi)).map((g) => `${g.source}: ${g.snippet}`),
    });
  }

  const summarize = (rs: Row[]) => ({
    n: rs.length,
    recall5: mean(rs.map((r) => r.recall5)),
    recall10: mean(rs.map((r) => r.recall10)),
    precision5: mean(rs.map((r) => r.precision5)),
    mrr: mean(rs.map((r) => r.rr)),
  });
  const byCategory = Object.fromEntries(
    [...new Set(rows.map((r) => r.category))].sort().map((c) => [c, summarize(rows.filter((r) => r.category === c))]),
  );
  const overall = summarize(rows);

  const f = (x: number) => x.toFixed(2).padStart(5);
  console.log(`category          n   R@5  R@10   P@5   MRR`);
  for (const [c, s] of [...Object.entries(byCategory), ["OVERALL", overall] as const]) {
    console.log(`${c.padEnd(15)} ${String(s.n).padStart(3)} ${f(s.recall5)} ${f(s.recall10)} ${f(s.precision5)} ${f(s.mrr)}`);
  }
  console.log(`(${questions.length - scored.length} questions have no gold chunks and are not scored)`);
  for (const r of rows.filter((r) => r.recall10 < 1)) {
    console.log(`  ${r.id} R@10=${r.recall10.toFixed(2)} first hit=${r.firstHitRank ?? "none"}  missed: ${r.missed.join(" | ")}`);
  }

  mkdirSync("eval/results", { recursive: true });
  const file = `eval/results/${name}.json`;
  writeFileSync(
    file,
    JSON.stringify(
      { name, date: new Date().toISOString(), k: K, search: "VectorStore.search (hybrid), no filters", overall, byCategory, questions: rows },
      null,
      2,
    ) + "\n",
  );
  if (rewriteMs) console.log(`Rewrite latency: ${Math.round(rewriteMs / scored.length)} ms per question`);
  console.log(`Saved ${file}`);
}

main().then(() => process.exit(0));
