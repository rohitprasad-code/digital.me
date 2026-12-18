/**
 * Latency benchmark through the real chat route, in this process. The first
 * request is a cold start; the rest are warm. Step timings come from the
 * request's trace in Phoenix (OTEL_EXPORTER_OTLP_ENDPOINT), so tracing must
 * be on.
 *
 *   ANSWER_CACHE=off GROUNDING=off LLM_PROVIDER=groq LLM_FALLBACK=off GROQ_CHAT_MODEL=openai/gpt-oss-20b \
 *   npx tsx -r dotenv/config eval/latency_bench.ts dotenv_config_path=.env.local [--label before] [--pause 25]
 *
 * "Ready" is when the prompt is ready, i.e. when the first model call starts:
 * everything before it is routing, caching, retrieval and setup.
 */
import { mkdirSync, writeFileSync } from "fs";
import path from "path";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

export const QUESTIONS = [
  "Where did you study?",
  "What databases have you used?",
  "Which reranker did you try?",
  "What do you do for fun?",
  "Tell me about your digital twin project",
  "What languages do you code in?",
  "Which frontend frameworks do you use?",
  "What is your current role?",
  "Have you run a half marathon?",
  "What cloud platforms have you worked with?",
];

interface Span { name: string; start_time: string; end_time: string; context: { trace_id: string } }

export function percentile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** Per-trace timings: total, time until the first model call, and each step. */
export function timings(spans: Span[]) {
  const t = (s: string) => Date.parse(s);
  const root = spans.find((s) => s.name === "chat.request");
  if (!root) return null;
  const t0 = t(root.start_time);
  const firstLlm = spans.filter((s) => s.name === "gen_ai.chat").map((s) => t(s.start_time)).sort((a, b) => a - b)[0];
  const steps: Record<string, number> = {};
  for (const s of spans) if (s !== root) steps[s.name] = (steps[s.name] ?? 0) + t(s.end_time) - t(s.start_time);
  return { total: t(root.end_time) - t0, ready: firstLlm ? firstLlm - t0 : null, steps };
}

async function main() {
  const label = arg("--label") ?? "run";
  const pauseMs = Number(arg("--pause") ?? 25) * 1000;
  const phoenix = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:6006").replace(/\/v1\/traces\/?$/, "").replace(/\/$/, "");
  const { POST } = await import("../app/api/chat/route");
  const ids: string[] = [];
  for (const [i, q] of QUESTIONS.entries()) {
    const started = Date.now();
    const res = await (POST as unknown as (r: Request) => Promise<Response>)(
      new Request("http://bench.local/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: q }], provider: "groq" }),
      }),
    );
    await res.text();
    ids.push(res.headers.get("x-trace-id") ?? "");
    console.log(`${label} #${i} ${Date.now() - started}ms model=${res.headers.get("x-model")} ${q}`);
    if (i < QUESTIONS.length - 1) await new Promise((r) => setTimeout(r, pauseMs));
  }
  await new Promise((r) => setTimeout(r, 6000)); // let the exporter flush
  const spans: Span[] = (await (await fetch(`${phoenix}/v1/projects/default/spans?limit=1000`)).json()).data;
  const rows = ids.map((id, i) => ({ i, cold: i === 0, ...timings(spans.filter((s) => s.context.trace_id === id)) }));
  const warm = rows.filter((r) => !r.cold && r.total != null);
  const pick = (k: "total" | "ready") => warm.map((r) => r[k] ?? 0);
  const step = (name: string) => warm.map((r) => r.steps?.[name] ?? 0);
  const summary = {
    label,
    cold: { total: rows[0].total, ready: rows[0].ready },
    warm: {
      n: warm.length,
      totalP50: percentile(pick("total"), 0.5), totalP95: percentile(pick("total"), 0.95),
      readyP50: percentile(pick("ready"), 0.5), readyP95: percentile(pick("ready"), 0.95),
      retrievalP50: percentile(step("retrieval"), 0.5), retrievalP95: percentile(step("retrieval"), 0.95),
      generateP50: percentile(step("gen_ai.chat"), 0.5),
    },
  };
  console.log(JSON.stringify(summary));
  const dir = path.join("eval", "results", "latency");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${label}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify({ summary, rows }, null, 2));
}

if (process.argv[1]?.endsWith("latency_bench.ts")) main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
