/**
 * Time questions: similarity search against the timeline (memory/retrieval/timeline.ts).
 * The right records are worked out from the database on every run, so a new
 * Strava or GitHub sync can't make the expected answers go stale.
 *   npx tsx -r dotenv/config eval/time_retrieval.ts dotenv_config_path=.env.local
 */
import { readFileSync } from "node:fs";
import { VectorStore, type Document } from "../memory/vector_store";
import { MemoryRouter, getCategoryForMemoryType } from "../memory/router";
import { searchTimeline } from "../memory/retrieval/timeline";

interface TimeQuestion {
  id: string;
  question: string;
  kind: string;
  pick: "latest" | "first" | "all";
  from?: string;
  to?: string;
  now?: string;
}

// Written separately from the code under test, straight from the chunk formats.
const GOLD: Record<string, RegExp> = {
  run: /^Run .*\(ID|Type: Run\b/,
  swim: /^Swim .*\(ID|Type: Swim\b/,
  walk: /^Walk .*\(ID|Type: Walk\b/,
  weight: /^WeightTraining .*\(ID|Type: WeightTraining\b/,
  any: /\(ID: \d+\)|^Strava Activity:/,
  repo: /GitHub repository named/i,
};

const time = (d: Document) => new Date(d.occurredAt!).getTime();

function goldFor(q: TimeQuestion, docs: Document[]): Set<string> {
  const from = q.from ? Date.parse(`${q.from}T00:00:00Z`) : -Infinity;
  const to = q.to ? Date.parse(`${q.to}T23:59:59.999Z`) : Infinity;
  const all = docs.filter((d) => GOLD[q.kind].test(d.content) && d.metadata.type !== "key_fact" && time(d) >= from && time(d) <= to);
  if (q.pick === "all") return new Set(all.map((d) => d.id));
  const best = q.pick === "latest" ? Math.max(...all.map(time)) : Math.min(...all.map(time));
  return new Set(all.filter((d) => time(d) === best).map((d) => d.id));
}

async function main() {
  const store = new VectorStore();
  await store.load();
  const router = new MemoryRouter();
  const docs = await store.getAllDocuments();
  const questions: TimeQuestion[] = readFileSync("eval/time_questions.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

  const before = async (q: TimeQuestion, now: Date) => {
    const category = getCategoryForMemoryType(await router.route(q.question));
    const range = category === "dynamic" ? router.dateRange(q.question, now) : null;
    return store.search(q.question, 10, { category, viewer: "owner", ...(range && { occurredAfter: range.after, occurredBefore: range.before }) });
  };
  const after = async (q: TimeQuestion, now: Date) => (await searchTimeline(store, q.question, "owner", now))?.results ?? before(q, now);

  const totals = { before: 0, after: 0, beforeFull: 0, afterFull: 0 };
  console.log("id   gold  similarity     timeline");
  for (const q of questions) {
    const now = q.now ? new Date(`${q.now}T12:00:00Z`) : new Date();
    const gold = goldFor(q, docs);
    const score = (r: { doc: Document }[]) => {
      const found = r.filter(({ doc }) => gold.has(doc.id)).length / gold.size;
      const rank = r.findIndex(({ doc }) => gold.has(doc.id)) + 1;
      return { found, rank };
    };
    const [b, a] = [score(await before(q, now)), score(await after(q, now))];
    totals.before += b.found;
    totals.after += a.found;
    totals.beforeFull += +(b.found === 1);
    totals.afterFull += +(a.found === 1);
    const f = (s: { found: number; rank: number }) => `${s.found.toFixed(2)} rank ${s.rank || "-"}`.padEnd(14);
    console.log(`${q.id}  ${String(gold.size).padStart(3)}  ${f(b)} ${f(a)} ${q.question}`);
  }
  const n = questions.length;
  console.log(`\nrecall: similarity ${(totals.before / n).toFixed(2)}, timeline ${(totals.after / n).toFixed(2)}`);
  console.log(`every right record found: similarity ${totals.beforeFull}/${n}, timeline ${totals.afterFull}/${n}`);
  await store.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
