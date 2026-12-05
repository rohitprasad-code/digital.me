/**
 * Picks 15 answers for hand grading (spread over categories and answering
 * models) and writes eval/results/hand_grades.json with empty grades to fill
 * in. Then `--agree` compares your grades with eval/results/judged.jsonl.
 *   npx tsx eval/hand_grade.ts          # create the file (never overwrites)
 *   npx tsx eval/hand_grade.ts --agree  # agreement with the judge
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const OUT = "eval/results/hand_grades.json";
const jsonl = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

interface Grade { id: string; correct: boolean | null; faithful: boolean | null; note?: string }

/** Share of items where both graders gave a verdict and the verdicts match. */
export function agreement(mine: Grade[], judge: Map<string, Grade>, field: "correct" | "faithful") {
  const pairs = mine
    .filter((m) => m[field] !== null && judge.get(m.id)?.[field] != null)
    .map((m) => [m[field], judge.get(m.id)![field]]);
  const same = pairs.filter(([a, b]) => a === b).length;
  return { agree: same, n: pairs.length, rate: pairs.length ? same / pairs.length : 0 };
}

function create() {
  if (existsSync(OUT)) return console.log(`${OUT} exists; not overwriting.`);
  const qs = new Map(jsonl("eval/questions.jsonl").map((q) => [q.id, q]));
  const answers = jsonl("eval/results/answers.jsonl");
  // Round-robin over categories so each one is represented.
  const byCat = new Map<string, typeof answers>();
  for (const a of answers) {
    const c = qs.get(a.id).category;
    byCat.set(c, [...(byCat.get(c) ?? []), a]);
  }
  const picked: typeof answers = [];
  for (let i = 0; picked.length < 15; i++) {
    for (const list of byCat.values()) if (list[i] && picked.length < 15) picked.push(list[i]);
  }
  const rows = picked.map((a) => {
    const q = qs.get(a.id);
    return { id: a.id, category: q.category, question: q.question, gold: q.gold_answer, answeredBy: a.model, answer: a.answer, correct: null, faithful: null, note: "" };
  });
  writeFileSync(OUT, JSON.stringify(rows, null, 2) + "\n");
  console.log(`Wrote ${rows.length} rows to ${OUT}. Set correct/faithful to true or false.`);
}

function agree() {
  const mine: Grade[] = JSON.parse(readFileSync(OUT, "utf8"));
  const judge = new Map(jsonl("eval/results/judged.jsonl").map((r) => [r.id, r]));
  for (const f of ["correct", "faithful"] as const) {
    const a = agreement(mine, judge, f);
    console.log(`${f}: ${a.agree}/${a.n} agree (${Math.round(a.rate * 100)}%)`);
  }
  for (const m of mine) {
    const j = judge.get(m.id);
    if (j && (m.correct !== j.correct || m.faithful !== j.faithful))
      console.log(`  ${m.id} you=${m.correct}/${m.faithful} judge=${j.correct}/${j.faithful} · ${j.reason}`);
  }
}

if (process.argv[1]?.endsWith("hand_grade.ts")) (process.argv.includes("--agree") ? agree : create)();
