/**
 * Router accuracy on eval/router_cases.json.
 *   npx tsx -r dotenv/config eval/router_eval.ts dotenv_config_path=.env.local [--llm-only]
 * Scores the keyword rules (what the app uses) and the LLM classifier, with
 * and without the few-shot examples, for both decisions: which memory store
 * to search and which persona answers.
 *
 * The router falls back to the keyword rules when every LLM provider fails,
 * which would silently score the keywords as "LLM". Those calls are counted
 * and retried after a pause (the free tier asks for ~25 s waits); any that
 * still fail are reported.
 */
import fs from "fs";
import path from "path";
import { MemoryRouter, MemoryType, MEMORY_EXAMPLES, PERSONA_EXAMPLES } from "../memory/router";

type Case = { q: string; memory: string; persona: string };
const cases: Case[] = JSON.parse(fs.readFileSync(path.join(__dirname, "router_cases.json"), "utf-8"));
const MEMORY: Record<MemoryType, string> = {
  [MemoryType.STATIC]: "static",
  [MemoryType.DYNAMIC]: "dynamic",
  [MemoryType.CONVERSATIONAL]: "conversational",
};

let llmFailures = 0;
const origError = console.error;
console.error = (...args: unknown[]) => {
  if (/falling back to keywords/.test(String(args[0]))) llmFailures++;
  else origError(...args);
};

/** Calls `fn`; if the router had to fall back to keywords, waits out the rate limit and tries again. */
async function viaLLM<T>(fn: () => Promise<T>, llm: boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const before = llmFailures;
    const out = await fn();
    if (!llm || llmFailures === before || attempt >= 4) return out;
    llmFailures = before; // retrying, so this one doesn't count
    await new Promise((r) => setTimeout(r, 30000));
  }
}

async function score(label: string, router: MemoryRouter, pauseMs: number) {
  llmFailures = 0;
  let mem = 0, per = 0;
  const misses: string[] = [];
  for (const c of cases) {
    const llm = pauseMs > 0;
    const m = MEMORY[await viaLLM(() => router.route(c.q), llm)];
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    const p = await viaLLM(() => router.detectIntent(c.q), llm);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    if (m === c.memory) mem++; else misses.push(`  memory  "${c.q}" → ${m} (want ${c.memory})`);
    if (p === c.persona) per++; else misses.push(`  persona "${c.q}" → ${p} (want ${c.persona})`);
  }
  const pct = (n: number) => `${n}/${cases.length} (${Math.round((100 * n) / cases.length)}%)`;
  const warn = llmFailures ? `  ⚠️ ${llmFailures} calls still fell back to keywords after retries` : "  (every call answered by the LLM)";
  console.log(`\n${label}: memory ${pct(mem)} · persona ${pct(per)}${warn}`);
  console.log(misses.join("\n"));
}

(async () => {
  if (!process.argv.includes("--llm-only")) {
    await score("Keyword rules (used by the app)", new MemoryRouter(false), 0);
  }
  const saved = [[...MEMORY_EXAMPLES], [...PERSONA_EXAMPLES]] as const;
  MEMORY_EXAMPLES.length = 0;
  PERSONA_EXAMPLES.length = 0;
  await score("LLM classifier, zero-shot", new MemoryRouter(true), 4000);
  MEMORY_EXAMPLES.push(...saved[0]);
  PERSONA_EXAMPLES.push(...saved[1]);
  await score("LLM classifier, few-shot (2 per class)", new MemoryRouter(true), 4000);
  process.exit(0);
})();
