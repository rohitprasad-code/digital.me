/**
 * Chain of thought on multi-step questions: same model and prompt, with and
 * without the <thinking>/<answer> note. Prints each answer, its latency and
 * output length so correctness can be judged against the expected value.
 *   npx tsx -r dotenv/config eval/cot_eval.ts dotenv_config_path=.env.local
 */
import { buildPrompt } from "../model/prompts/chat_prompt";
import { getLLMProvider } from "../model/providers/provider";
import { REASONING_NOTE, stripThinking } from "../model/prompts/reasoning";

const CASES = [
  { q: "How many months of professional experience do you have in total, counting both jobs, as of December 2026?", want: "≈ 6 + 25 = ~31 months (2.5 years)" },
  { q: "How long was the gap between the end of your internship and the start of your job at TCS?", want: "Jan 2024 → Nov 2024 ≈ 9–10 months" },
  { q: "Did your internship happen before, during or after your degree?", want: "during (final year; degree 2020–2024)" },
  { q: "How many years after starting college did you start at TCS?", want: "2020 → Nov 2024 ≈ 4 years" },
  { q: "Across your two listed projects, how many distinct technologies did you use?", want: "3 + 4 = 7" },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ask(q: string, cot: boolean) {
  const p = buildPrompt({
    mode: "default",
    chunks: [],
    conversation: [{ role: "user", content: q }],
    note: cot ? REASONING_NOTE : undefined,
  });
  const llm = getLLMProvider();
  for (let attempt = 0; ; attempt++) {
    const t0 = Date.now();
    try {
      const res = await llm.chat([{ role: "system", content: p.system }, ...p.messages]);
      return { ms: Date.now() - t0, raw: res.content, shown: stripThinking(res.content) };
    } catch (e) {
      if (attempt >= 6) throw e;
      await sleep(5000);
    }
  }
}

(async () => {
  for (const c of CASES) {
    console.log(`\nQ: ${c.q}\n   expected: ${c.want}`);
    for (const cot of [false, true]) {
      const r = await ask(c.q, cot);
      console.log(`   ${cot ? "CoT  " : "plain"} ${r.ms}ms raw=${r.raw.length}ch → ${r.shown.replace(/\n/g, " ")}`);
      
    }
  }
})();
