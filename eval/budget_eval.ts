/**
 * Quality against context budget.
 *   npx tsx -r dotenv/config eval/budget_eval.ts dotenv_config_path=.env.local \
 *     [--offline 500,1000,1500,2000,3000,4000,6000] [--online 1000,2000,4000] [--set smoke|full] [--limit n]
 *     [--pause 15] [--judge groq|ollama|gemini] [--judge-model id] [--full-evidence]
 *
 * Offline (no LLM calls): retrieves the top 10 for every question with gold
 * chunks, fills each budget best-first, and reports how many gold chunks
 * survive (recall within the budget) and the context tokens used.
 * Online: answers the set through the chat route at each budget (CONTEXT_BUDGETS
 * is read per request), records real input/output tokens, and grades answers
 * with a judge on a different model. Saves eval/results/budget/<time>.json.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { getEncoding } from "js-tiktoken";
import { matchesGold, type GoldChunk } from "./gold";
import { judge } from "./judge";
import { withBackoff } from "./run";
import { fillBudget } from "../memory/context_budget";
import { stripCitations } from "../model/middleware/citations";

type Question = { id: string; question: string; gold_answer: string; category: string; gold_chunks?: GoldChunk[] };
const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const nums = (s?: string) => (s ? s.split(",").map(Number).filter((n) => n > 0) : []);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const enc = getEncoding("cl100k_base");

async function main() {
  const offline = nums(arg("--offline") ?? "500,1000,1500,2000,3000,4000,6000");
  const online = nums(arg("--online"));
  const set = arg("--set") ?? "smoke";
  const pauseMs = Number(arg("--pause") ?? 15) * 1000;
  const { VectorStore } = await import("../memory/vector_store");
  const store = new VectorStore();

  let questions: Question[] = readFileSync("eval/questions.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const out: Record<string, unknown> = { set };

  // ---- Offline: recall of gold chunks within each budget -----------------
  if (offline.length) {
    const withGold = questions.filter((q) => q.gold_chunks?.length);
    const rows = offline.map((b) => ({ budget: b, recall: [] as number[], tokens: [] as number[] }));
    for (const q of withGold) {
      const results = await store.search(q.question, 10, { viewer: "owner" });
      for (const row of rows) {
        const fill = fillBudget(results, (r) => enc.encode(r.doc.content).length, row.budget);
        const found = q.gold_chunks!.filter((g) => fill.kept.some((r) => matchesGold(r.doc, g))).length;
        row.recall.push(found / q.gold_chunks!.length);
        row.tokens.push(fill.used);
      }
    }
    const summary = rows.map((r) => ({ budget: r.budget, recall: +mean(r.recall).toFixed(3), contextTokens: Math.round(mean(r.tokens)) }));
    console.log(`\nOffline, ${withGold.length} questions with gold chunks (top 10 retrieved):`);
    for (const s of summary) console.log(`  budget ${String(s.budget).padStart(5)}  recall ${s.recall.toFixed(3)}  avg context ${s.contextTokens} tokens`);
    out.offline = summary;
  }

  // ---- Online: answers at each budget --------------------------------------
  if (online.length) {
    if (set === "smoke") {
      const ids = new Set(JSON.parse(readFileSync("eval/smoke.json", "utf8")).ids);
      questions = questions.filter((q) => ids.has(q.id));
    }
    const { POST } = await import("../app/api/chat/route");
    const { getSingleProvider } = await import("../model/providers/provider");
    // The judge must not be the answering model: --judge picks the provider, --judge-model its model.
    const base = getSingleProvider(arg("--judge") ?? "groq");
    const judgeModel = arg("--judge-model") ?? "openai/gpt-oss-120b";
    const judgeProvider = { ...base, chat: (m: Parameters<typeof base.chat>[0], o?: Parameters<typeof base.chat>[1]) => base.chat(m, { ...o, model: judgeModel }) } as typeof base;
    const me = JSON.parse(readFileSync("public/codes/me.json", "utf8"));
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { email, phone, ...publicProfile } = me.profile;
    const profile = JSON.stringify({ ...me, profile: publicProfile });
    const metricsFile = "data/metrics/answers.jsonl";

    const limit = Number(arg("--limit") ?? 0);
    if (limit) questions = questions.slice(0, limit);
    type Row = { id: string; correct: number; input: number; output: number; ms: number; model: string | null };
    const per = new Map<number, Row[]>(online.map((b) => [b, []]));
    // Each question at every budget back to back, so a rate limit that starts
    // mid-run affects all budgets alike.
    for (const q of questions) {
      const results = await store.search(q.question, 10, { viewer: "owner" });
      // --full-evidence sends the profile and top chunks (~7k tokens a call);
      // by default the judge compares against the gold answer only (~600),
      // which is what correctness needs and fits Groq's daily token limits.
      const evidence = process.argv.includes("--full-evidence")
        ? `<profile>${profile}</profile>\n` + results.map((c) => `<chunk>${c.doc.content}</chunk>`).join("\n")
        : `(Not provided: judge correctness against the gold answer.)`;
      for (const budget of online) {
        process.env.CONTEXT_BUDGETS = `all=${budget}`;
        const started = Date.now();
        const res = await (POST as unknown as (r: Request) => Promise<Response>)(
          new Request("http://budget.local/api/chat", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messages: [{ role: "user", content: q.question }], provider: "groq" }),
          }),
        );
        const answer = await res.text();
        const ms = Date.now() - started;
        const model = res.headers.get("x-model");
        const traceId = res.headers.get("x-trace-id");
        const rec = readFileSync(metricsFile, "utf8").trim().split("\n").reverse().map((l) => JSON.parse(l)).find((r) => r.traceId === traceId);
        let ok = -1; // -1: no model answered; -2: judge failed. Neither is scored.
        if (model && model !== "unknown") {
          // Retried with backoff; a judge that still fails leaves the answer unscored (-2), not wrong.
          const v = await withBackoff(async () => {
            const r = await judge(judgeProvider, { question: q.question, goldAnswer: q.gold_answer, answer: stripCitations(answer), evidence });
            if (!r.ok) throw new Error(r.error);
            return r;
          }, [20_000, 45_000]).catch((e) => {
            console.error(`judge failed for ${q.id}: ${String(e).replace(/org_\w+/, "org").slice(0, 300)}`);
            return null;
          });
          ok = v ? (v.data.correct ? 1 : 0) : -2;
        }
        per.get(budget)!.push({ id: q.id, correct: ok, input: rec?.inputTokens ?? 0, output: rec?.outputTokens ?? 0, ms, model });
        console.error(`budget ${budget} ${q.id} ${model} correct=${ok} in=${rec?.inputTokens ?? "?"} out=${rec?.outputTokens ?? "?"} ${ms}ms`);
        if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
    // Score only questions every budget answered, so all budgets are compared on the same set.
    const answeredByAll = questions.filter((q) => online.every((b) => per.get(b)!.find((r) => r.id === q.id)!.correct >= 0)).map((q) => q.id);
    const summary = online.map((budget) => {
      const rows = per.get(budget)!.filter((r) => answeredByAll.includes(r.id));
      const s = {
        budget,
        n: rows.length,
        unanswered: per.get(budget)!.filter((r) => r.correct === -1).length,
        unjudged: per.get(budget)!.filter((r) => r.correct === -2).length,
        correctness: +mean(rows.map((p) => p.correct)).toFixed(3),
        inputTokens: Math.round(mean(rows.map((p) => p.input))),
        outputTokens: Math.round(mean(rows.map((p) => p.output))),
        latencyMs: Math.round(mean(rows.map((p) => p.ms))),
        models: [...new Set(rows.map((p) => p.model))],
      };
      console.log(`budget ${budget}: correctness ${s.correctness} (n=${s.n}, unanswered ${s.unanswered}, unjudged ${s.unjudged}) input ${s.inputTokens} output ${s.outputTokens} latency ${s.latencyMs}ms models ${s.models.join(",")}`);
      return { ...s, per: per.get(budget) };
    });
    out.online = summary;
  }

  mkdirSync("eval/results/budget", { recursive: true });
  const file = `eval/results/budget/${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`saved ${file}`);
  process.exit(0);
}

main();
