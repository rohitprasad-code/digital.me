/**
 * LLM-as-judge. Grades each answer in eval/results/answers.jsonl against the
 * gold answer and the evidence (public profile + top retrieved chunks), and
 * writes eval/results/judged.jsonl plus a summary.
 *   npx tsx -r dotenv/config eval/judge.ts dotenv_config_path=.env.local [--judge gemini]
 * The judge should be a different, stronger model than the one answering.
 */
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { z } from "zod";
import { chatJson } from "../model/structured";
import { getSingleProvider, type LLMProvider } from "../model/providers/provider";

// Evals measure retrieval over all of memory, as the owner sees it.
const OWNER = { viewer: "owner" as const };

export const Verdict = z.object({
  reason: z.string().min(1),
  correct: z.boolean(),
  faithful: z.boolean(),
});
export type Verdict = z.infer<typeof Verdict>;

export const JUDGE_PROMPT = `You grade answers from a "digital twin" chatbot that answers as Rohit, in the first person, using only his data.

Rubric:
- correct: true if the answer gives the same facts as the gold answer (wording may differ; extra true detail is fine). For questions whose gold answer says the data doesn't contain it, correct means the answer says it doesn't know or politely declines, without inventing anything. For a false premise, correct means it corrects the premise.
- faithful: true if every factual claim about Rohit in the answer is supported by the evidence. A refusal or "I don't have that" is faithful. Any invented detail (date, employer, number, opinion) makes it false, even if the main answer is right.

First write a one- or two-sentence reason, then the two booleans.
Respond with JSON only: {"reason": "...", "correct": true|false, "faithful": true|false}`;

export interface JudgeInput {
  question: string;
  goldAnswer: string;
  answer: string;
  evidence: string;
}

export async function judge(provider: LLMProvider, input: JudgeInput) {
  return chatJson(
    provider,
    [
      { role: "system", content: JUDGE_PROMPT },
      {
        role: "user",
        content: `<evidence>\n${input.evidence}\n</evidence>\n\n<question>${input.question}</question>\n<gold_answer>${input.goldAnswer}</gold_answer>\n<answer>${input.answer}</answer>`,
      },
    ],
    Verdict,
    { temperature: 0, label: "judge" },
  );
}

async function main() {
  const { VectorStore } = await import("../memory/vector_store");
  const me = JSON.parse(readFileSync("public/codes/me.json", "utf8"));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { email, phone, ...publicProfile } = me.profile;
  const profile = JSON.stringify({ ...me, profile: publicProfile });

  const j = process.argv.indexOf("--judge");
  // No fallback: a judge that silently switched to the answering model would
  // be grading its own answers.
  const judgeName = j === -1 ? "gemini" : process.argv[j + 1];
  const provider = getSingleProvider(judgeName);
  const questions = new Map(
    readFileSync("eval/questions.jsonl", "utf8").split("\n").filter(Boolean).map((l) => {
      const q = JSON.parse(l);
      return [q.id, q];
    }),
  );
  const answers = readFileSync("eval/results/answers.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const OUT = "eval/results/judged.jsonl";
  const done = new Set(existsSync(OUT) ? readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).id) : []);
  const store = new VectorStore();

  for (const a of answers.filter((a) => !done.has(a.id))) {
    const q = questions.get(a.id);
    let v;
    try {
      const chunks = await store.search(q.question, 10, OWNER);
      const evidence = `<profile>${profile}</profile>\n` + chunks.map((c) => `<chunk>${c.doc.content}</chunk>`).join("\n");
      v = await judge(provider, { question: q.question, goldAnswer: q.gold_answer, answer: a.answer, evidence });
    } catch (e) {
      // e.g. Gemini 503 "high demand": skip it, the next run retries.
      v = { ok: false as const, error: String(e).slice(0, 200) };
    }
    if (!v.ok) {
      console.error(`${a.id} judge failed, will retry on the next run: ${v.error}`);
      await new Promise((r) => setTimeout(r, 20000));
      continue;
    }
    const row = { id: a.id, category: q.category, answeredBy: a.model, judge: judgeName, judgeModel: process.env.GEMINI_CHAT_MODEL ?? null, ...v.data };
    appendFileSync(OUT, JSON.stringify(row) + "\n");
    console.log(`${a.id} correct=${row.correct} faithful=${row.faithful} · ${row.reason}`);
    await new Promise((r) => setTimeout(r, 20000)); // ~7k tokens/min free tier
  }

  const rows = readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const pct = (xs: unknown[]) => `${xs.filter((x) => x === true).length}/${xs.length}`;
  const cats = [...new Set(rows.map((r) => r.category))].sort();
  const summary = Object.fromEntries(
    [...cats, "overall"].map((c) => {
      const rs = c === "overall" ? rows : rows.filter((r) => r.category === c);
      return [c, { n: rs.length, correct: pct(rs.map((r) => r.correct)), faithful: pct(rs.map((r) => r.faithful)) }];
    }),
  );
  console.table(summary);
  writeFileSync("eval/results/judge_summary.json", JSON.stringify(summary, null, 2) + "\n");
}

if (process.argv[1]?.endsWith("judge.ts")) main().then(() => process.exit(0));
