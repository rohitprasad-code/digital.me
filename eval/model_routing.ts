/**
 * Model routing on the eval questions.
 *
 *   --share     Which tier each question would get, without calling a model.
 *   --compare   Answers every question with every listed setting back to back
 *               (MODEL_ROUTING=small|large|auto) through the chat route and grades
 *               them with a judge on a different model. Reports correctness, tokens
 *               on each model, and latency, over the questions all settings answered.
 *
 *   npx tsx -r dotenv/config eval/model_routing.ts dotenv_config_path=.env.local --share
 *   LLM_PROVIDER=groq LLM_FALLBACK=off npx tsx -r dotenv/config eval/model_routing.ts dotenv_config_path=.env.local \
 *     --compare small,large,auto [--set smoke] [--limit 12] [--pause 20] [--judge groq] [--judge-model qwen/qwen3.8-27b]
 *   ... --rejudge eval/results/model_routing/<time>.json   grades again answers whose judge failed
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { MemoryRouter, getCategoryForMemoryType } from "../memory/router";
import { relevantServers } from "../memory/agent_gate";
import { enabledMcpServers } from "../utils/workspace";
import { needsReasoning } from "../model/prompts/reasoning";
import { chooseTier, tierModel, type RoutingMode } from "../model/providers/model_tier";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

interface Question { id: string; question: string; gold_answer: string; category: string }

function loadQuestions(set: string): Question[] {
  let qs: Question[] = readFileSync("eval/questions.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  if (set === "smoke") {
    const ids = new Set(JSON.parse(readFileSync("eval/smoke.json", "utf8")).ids);
    qs = qs.filter((q) => ids.has(q.id));
  }
  return qs;
}

async function share(questions: Question[]) {
  const router = new MemoryRouter();
  const servers = Object.keys(enabledMcpServers());
  const rows = [];
  for (const q of questions) {
    const category = getCategoryForMemoryType(await router.route(q.question));
    const agent = relevantServers(servers, q.question).length > 0;
    const pick = chooseTier({ category, multiStep: needsReasoning(q.question), agent, turns: 1 }, "auto");
    rows.push({ id: q.id, kind: q.category, ...pick });
  }
  const small = rows.filter((r) => r.tier === "small").length;
  console.log(`small tier: ${small}/${rows.length} (${Math.round((100 * small) / rows.length)}%)`);
  const why: Record<string, number> = {};
  for (const r of rows) why[`${r.tier}: ${r.reason}`] = (why[`${r.tier}: ${r.reason}`] ?? 0) + 1;
  console.log(JSON.stringify(why));
  const byKind: Record<string, string> = {};
  for (const k of [...new Set(rows.map((r) => r.kind))]) {
    const ks = rows.filter((r) => r.kind === k);
    byKind[k] = `${ks.filter((r) => r.tier === "small").length}/${ks.length} small`;
  }
  console.log(JSON.stringify(byKind));
  return rows;
}

async function compare(questions: Question[], settings: RoutingMode[]) {
  const pauseMs = Number(arg("--pause") ?? 20) * 1000;
  const { POST } = await import("../app/api/chat/route");
  const judgeProvider = await makeJudge();
  const metricsFile = process.env.METRICS_FILE || path.join("data", "metrics", "answers.jsonl");
  const per = new Map<RoutingMode, Row[]>(settings.map((s) => [s, []]));
  for (const q of questions) {
    for (const s of settings) {
      process.env.MODEL_ROUTING = s;
      const started = Date.now();
      const res = await (POST as unknown as (r: Request) => Promise<Response>)(
        new Request("http://routing.local/api/chat", {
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
      const ok = model && model !== "unknown" ? await grade(judgeProvider, q, answer) : -1; // -1: no model answered
      per.get(s)!.push({ id: q.id, correct: ok, input: rec?.inputTokens ?? 0, output: rec?.outputTokens ?? 0, ms, model, answer });
      console.error(`${s} ${q.id} ${model} correct=${ok} in=${rec?.inputTokens ?? "?"} ${ms}ms`);
      if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    }
  }
  return summarise(questions, settings, per);
}

/** Judge provider for --judge and --judge-model (default: qwen on Groq). */
async function makeJudge() {
  const { getSingleProvider } = await import("../model/providers/provider");
  const base = getSingleProvider(arg("--judge") ?? "groq");
  const judgeModel = arg("--judge-model") ?? "qwen/qwen3.8-27b";
  return { ...base, chat: (m: Parameters<typeof base.chat>[0], o?: Parameters<typeof base.chat>[1]) => base.chat(m, { ...o, model: judgeModel }) } as typeof base;
}

/** 1 correct, 0 wrong, -2 the judge failed. */
async function grade(judgeProvider: Awaited<ReturnType<typeof makeJudge>>, q: Question, answer: string): Promise<number> {
  const { judge } = await import("./judge");
  const { withBackoff } = await import("./run");
  const v = await withBackoff(async () => {
    const r = await judge(judgeProvider, { question: q.question, goldAnswer: q.gold_answer, answer, evidence: "(Not provided: judge correctness against the gold answer.)" });
    if (!r.ok) throw new Error(r.error);
    return r;
  }, [20_000, 45_000]).catch(() => null);
  return v ? (v.data.correct ? 1 : 0) : -2;
}

type Row = { id: string; correct: number; input: number; output: number; ms: number; model: string | null; answer: string };

/** Grades again the answers a saved run's judge could not grade. */
async function rejudge(file: string, questions: Question[]) {
  const saved = JSON.parse(readFileSync(file, "utf8")) as { compare: { setting: RoutingMode; per: Row[] }[] };
  const judgeProvider = await makeJudge();
  const pauseMs = Number(arg("--pause") ?? 5) * 1000;
  const per = new Map<RoutingMode, Row[]>();
  for (const c of saved.compare) {
    for (const r of c.per) {
      const q = questions.find((x) => x.id === r.id);
      if (q && r.correct === -2 && r.answer) {
        r.correct = await grade(judgeProvider, q, r.answer);
        console.error(`${c.setting} ${r.id} correct=${r.correct}`);
        if (pauseMs) await new Promise((res) => setTimeout(res, pauseMs));
      }
    }
    per.set(c.setting, c.per);
  }
  const ids = new Set(saved.compare[0].per.map((r) => r.id));
  return summarise(questions.filter((q) => ids.has(q.id)), saved.compare.map((c) => c.setting), per);
}

function summarise(questions: Question[], settings: RoutingMode[], per: Map<RoutingMode, Row[]>) {
  const scored = questions.filter((q) => settings.every((s) => per.get(s)!.find((r) => r.id === q.id)!.correct >= 0)).map((q) => q.id);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const large = tierModel("large");
  return settings.map((s) => {
    const rows = per.get(s)!.filter((r) => scored.includes(r.id));
    const onLarge = rows.filter((r) => r.model?.includes(large));
    const summary = {
      setting: s,
      n: rows.length,
      correctness: +mean(rows.map((r) => r.correct)).toFixed(3),
      tokens: Math.round(mean(rows.map((r) => r.input + r.output))),
      shareOnLarge: rows.length ? +(onLarge.length / rows.length).toFixed(2) : 0,
      latencyMs: Math.round(mean(rows.map((r) => r.ms))),
    };
    console.log(JSON.stringify(summary));
    return { ...summary, per: per.get(s) };
  });
}

async function main() {
  const questions = loadQuestions(arg("--set") ?? "full");
  const limit = Number(arg("--limit") ?? 0);
  const out: Record<string, unknown> = {};
  if (process.argv.includes("--share")) out.share = await share(questions);
  const cmp = arg("--compare");
  if (cmp) out.compare = await compare(limit ? questions.slice(0, limit) : questions, cmp.split(",") as RoutingMode[]);
  const re = arg("--rejudge");
  if (re) out.compare = await rejudge(re, questions);
  const dir = path.join("eval", "results", "model_routing");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`saved ${file}`);
}

if (process.argv[1]?.endsWith("model_routing.ts")) main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
