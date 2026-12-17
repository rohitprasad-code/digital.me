/**
 * RAG metrics on top of the day-4 judge. For each question it asks an LLM, in
 * one call, which of the top-10 retrieved chunks are relevant, whether those
 * chunks hold everything needed to answer, and whether the answer addresses
 * the question. Combined with faithfulness and correctness from
 * eval/results/judged.jsonl, it labels each wrong answer as a retrieval or a
 * generation failure.
 *   npx tsx -r dotenv/config eval/rag_metrics.ts dotenv_config_path=.env.local [--judge gemini]
 * Writes eval/results/rag_metrics.jsonl (resumable) and rag_summary.json.
 *
 * The chunks are an unfiltered store.search(question, 10). The app filters by
 * the router's category first, so this approximates the context it used.
 */
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { z } from "zod";
import { chatJson } from "../model/structured";
import { getSingleProvider, type LLMProvider } from "../model/providers/provider";
import { mean } from "./metrics";

// Evals measure retrieval over all of memory, as the owner sees it.
const OWNER = { viewer: "owner" as const };

export const RagVerdict = z.object({
  reason: z.string().min(1),
  relevant_chunks: z.array(z.number().int()),
  context_recall: z.enum(["full", "partial", "none"]),
  answer_relevant: z.boolean(),
});
export type RagVerdict = z.infer<typeof RagVerdict>;

export const RAG_PROMPT = `You assess one turn of a "digital twin" chatbot that answers as Rohit, using retrieved chunks of his data.

You get the question, the gold answer, numbered chunks (as retrieved, best first) and the bot's answer.
- relevant_chunks: numbers of the chunks that contain information useful for the gold answer. Empty if none.
- context_recall: "full" if the chunks together contain every fact in the gold answer, "partial" if some, "none" if none. If the gold answer says the data doesn't contain it (no-answer or false-premise), use "full" when the chunks don't support the false claim.
- answer_relevant: true if the answer addresses what was asked (a correct refusal for a no-answer question counts), false if it answers a different question or dodges one it could answer.

First write a one- or two-sentence reason.
Respond with JSON only: {"reason": "...", "relevant_chunks": [1, 3], "context_recall": "full|partial|none", "answer_relevant": true|false}`;

/** Ragas-style context precision: mean of precision@k over the ranks k that hold a relevant chunk. */
export function contextPrecision(relevant: number[], retrieved: number): number {
  const rel = new Set(relevant.filter((r) => r >= 1 && r <= retrieved));
  if (rel.size === 0) return 0;
  let hits = 0;
  let sum = 0;
  for (let k = 1; k <= retrieved; k++) {
    if (rel.has(k)) {
      hits++;
      sum += hits / k;
    }
  }
  return sum / rel.size;
}

const RECALL_SCORE = { full: 1, partial: 0.5, none: 0 } as const;

/** Why a wrong answer was wrong: the context lacked the facts, or the model mishandled them. */
export function failureSource(correct: boolean, recall: RagVerdict["context_recall"]): "ok" | "retrieval" | "generation" {
  if (correct) return "ok";
  return recall === "full" ? "generation" : "retrieval";
}

export async function assess(
  provider: LLMProvider,
  input: { question: string; goldAnswer: string; answer: string; chunks: string[] },
) {
  const numbered = input.chunks.map((c, i) => `<chunk n="${i + 1}">${c}</chunk>`).join("\n");
  return chatJson(
    provider,
    [
      { role: "system", content: RAG_PROMPT },
      {
        role: "user",
        content: `<question>${input.question}</question>\n<gold_answer>${input.goldAnswer}</gold_answer>\n<chunks>\n${numbered}\n</chunks>\n<answer>${input.answer}</answer>`,
      },
    ],
    RagVerdict,
    { temperature: 0, label: "rag-metrics" },
  );
}

const jsonl = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

async function main() {
  const { VectorStore } = await import("../memory/vector_store");
  const j = process.argv.indexOf("--judge");
  const judgeName = j === -1 ? "gemini" : process.argv[j + 1];
  const provider = getSingleProvider(judgeName); // no fallback to the answering model
  const questions = new Map(jsonl("eval/questions.jsonl").map((q) => [q.id, q]));
  const judged = new Map(jsonl("eval/results/judged.jsonl").map((r) => [r.id, r]));
  const answers = jsonl("eval/results/answers.jsonl");
  const OUT = "eval/results/rag_metrics.jsonl";
  const done = new Set(existsSync(OUT) ? jsonl(OUT).map((r) => r.id) : []);
  const store = new VectorStore();

  for (const a of answers.filter((a) => !done.has(a.id))) {
    const q = questions.get(a.id);
    let v;
    let chunks: string[] = [];
    try {
      chunks = (await store.search(q.question, 10, OWNER)).map((c) => c.doc.content);
      v = await assess(provider, { question: q.question, goldAnswer: q.gold_answer, answer: a.answer, chunks });
    } catch (e) {
      v = { ok: false as const, error: String(e).slice(0, 200) };
    }
    if (!v.ok) {
      console.error(`${a.id} failed, will retry on the next run: ${v.error}`);
      await new Promise((r) => setTimeout(r, 20000));
      continue;
    }
    const jd = judged.get(a.id);
    const row = {
      id: a.id,
      category: q.category,
      ...v.data,
      context_precision: contextPrecision(v.data.relevant_chunks, chunks.length),
      faithful: jd?.faithful ?? null,
      correct: jd?.correct ?? null,
      failure: jd ? failureSource(jd.correct, v.data.context_recall) : null,
      judgeModel: process.env.GEMINI_CHAT_MODEL ?? null,
    };
    appendFileSync(OUT, JSON.stringify(row) + "\n");
    console.log(`${a.id} cp=${row.context_precision.toFixed(2)} cr=${row.context_recall} rel=${row.answer_relevant} ${row.failure} · ${row.reason}`);
    await new Promise((r) => setTimeout(r, 20000));
  }

  const rows = jsonl(OUT);
  const rate = (xs: (boolean | null)[]) => mean(xs.filter((x) => x !== null).map((x) => (x ? 1 : 0)));
  const cats = [...new Set(rows.map((r) => r.category))].sort();
  const summary = Object.fromEntries(
    [...cats, "overall"].map((c) => {
      const rs = c === "overall" ? rows : rows.filter((r) => r.category === c);
      const r2 = (x: number) => Math.round(x * 100) / 100;
      return [c, {
        n: rs.length,
        faithfulness: r2(rate(rs.map((r) => r.faithful))),
        answer_relevance: r2(rate(rs.map((r) => r.answer_relevant))),
        context_precision: r2(mean(rs.map((r) => r.context_precision))),
        context_recall: r2(mean(rs.map((r) => RECALL_SCORE[r.context_recall as RagVerdict["context_recall"]]))),
        correct: r2(rate(rs.map((r) => r.correct))),
        retrieval_failures: rs.filter((r) => r.failure === "retrieval").length,
        generation_failures: rs.filter((r) => r.failure === "generation").length,
      }];
    }),
  );
  console.table(summary);
  writeFileSync("eval/results/rag_summary.json", JSON.stringify(summary, null, 2) + "\n");
}

if (process.argv[1]?.endsWith("rag_metrics.ts")) main().then(() => process.exit(0));
