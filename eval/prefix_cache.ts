/**
 * Prompt-prefix caching benchmark: N back-to-back requests through Groq's
 * streaming API, cycling the context modes, with the same chunks and question.
 * Records time to first token and how many prompt tokens the provider served
 * from its cache, so two prompt layouts can be compared.
 *
 *   npx tsx -r dotenv/config eval/prefix_cache.ts dotenv_config_path=.env.local \
 *     [--layout static-first|mode-first] [--n 10] [--pause 15] [--model openai/gpt-oss-120b] [--modes default,recruiter,social]
 *
 * mode-first rebuilds the older layout, with the mode-specific part right after
 * the first line, so both layouts can be compared in one sitting.
 */
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import Groq from "groq-sdk";
import { buildPrompt, PROMPT_VERSION } from "../model/prompts/chat_prompt";
import { getEncoding } from "js-tiktoken";

const enc = getEncoding("cl100k_base");
const countTokens = (text: string) => enc.encode(text).length;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** The older layout: the mode-specific block moved up to just after the first line. */
export function modeFirst(system: string): string {
  const at = system.indexOf("\n## This conversation\n");
  if (at < 0) return system;
  const block = system.slice(at).trimEnd();
  const rest = system.slice(0, at).trimEnd();
  const firstBreak = rest.indexOf("\n\n", 1);
  return `${rest.slice(0, firstBreak)}\n${block}\n${rest.slice(firstBreak)}\n`;
}

/** Longest common prefix of two strings, in tokens. */
export function sharedPrefixTokens(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return countTokens(a.slice(0, i));
}

const CHUNKS = [
  { id: "c1", source: "me.json", content: "Product Engineer at Tata Consultancy Services, Pune, since Nov 2024." },
  { id: "c2", source: "resume.pdf", content: "Built a retrieval-augmented digital twin with Next.js, Postgres and pgvector." },
];

async function main() {
  const layout = arg("--layout") ?? "static-first";
  const label = arg("--label") ?? layout;
  const shape = (system: string) => (layout === "mode-first" ? modeFirst(system) : system);
  const n = Number(arg("--n") ?? 10);
  // gpt-oss-120b reports cached_tokens on Groq; gpt-oss-20b and qwen did not in a quick check.
  const model = arg("--model") ?? "openai/gpt-oss-120b";
  const modes = (arg("--modes") ?? "default,recruiter,social").split(",");
  const question = "Where do you work right now?";
  // No silent SDK retries: a retried request would count its backoff as latency.
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 0 });
  const pauseMs = Number(arg("--pause") ?? 15) * 1000;

  const systems = modes.map((m) => buildPrompt({ mode: m, chunks: CHUNKS, conversation: [{ role: "user", content: question }] }).system).map(shape);
  const shared = Math.min(...systems.slice(1).map((s) => sharedPrefixTokens(systems[0], s)));
  console.log(`${label}: prompt ${PROMPT_VERSION}, system ${countTokens(systems[0])} tokens, shared by all modes ${shared}`);

  const rows = [];
  for (let i = 0; i < n; i++) {
    const mode = modes[i % modes.length];
    const p = buildPrompt({ mode, chunks: CHUNKS, conversation: [{ role: "user", content: question }] });
    const started = performance.now();
    let ttft: number | null = null;
    let usage: { prompt_tokens?: number; prompt_time?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined;
    const stream = await groq.chat.completions.create({
      model,
      stream: true,
      temperature: 0,
      max_completion_tokens: 200,
      messages: [{ role: "system", content: shape(p.system) }, ...p.messages],
    });
    for await (const chunk of stream) {
      if (ttft === null && chunk.choices[0]?.delta?.content) ttft = performance.now() - started;
      const c = chunk as unknown as { usage?: typeof usage; x_groq?: { usage?: typeof usage } };
      usage = c.usage ?? c.x_groq?.usage ?? usage;
    }
    const total = performance.now() - started;
    const row = {
      i, mode,
      ttftMs: Math.round(ttft ?? total),
      totalMs: Math.round(total),
      promptTokens: usage?.prompt_tokens ?? null,
      cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
      prefillMs: usage?.prompt_time != null ? Math.round(usage.prompt_time * 1000) : null,
    };
    rows.push(row);
    console.log(`${label} #${i} ${mode.padEnd(9)} ttft ${row.ttftMs}ms total ${row.totalMs}ms prompt ${row.promptTokens} cached ${row.cachedTokens} prefill ${row.prefillMs}ms`);
    if (i < n - 1) await new Promise((r) => setTimeout(r, pauseMs));
  }
  const warm = rows.slice(1);
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const summary = {
    label, layout, model, prompt: PROMPT_VERSION, sharedPrefixTokens: shared,
    ttftMedianMs: median(warm.map((r) => r.ttftMs)),
    prefillMedianMs: median(warm.map((r) => r.prefillMs ?? 0)),
    cachedShare: +(warm.reduce((s, r) => s + r.cachedTokens, 0) / Math.max(1, warm.reduce((s, r) => s + (r.promptTokens ?? 0), 0))).toFixed(3),
  };
  console.log(`${label}: median ttft (requests 2-${n}) ${summary.ttftMedianMs}ms, prefill ${summary.prefillMedianMs}ms, prompt tokens served from cache ${(summary.cachedShare * 100).toFixed(0)}%`);
  const dir = path.join("eval", "results", "prefix_cache");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${label}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify({ summary, rows }, null, 2));
}

if (process.argv[1]?.endsWith("prefix_cache.ts")) main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
