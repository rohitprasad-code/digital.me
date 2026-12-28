/**
 * Speed and memory of local Ollama models on a twin-sized prompt (the real
 * system prompt plus retrieved chunks for a few questions).
 *
 *   npx tsx -r dotenv/config eval/quant_bench.ts dotenv_config_path=.env.local \
 *     --models llama3.2:3b-instruct-q4_K_M,llama3.2:3b-instruct-q8_0 [--runs 3]
 *
 * Reports, per model: prefill tokens/s (reading the prompt; high because Ollama
 * reuses the shared system prompt it already read), generation tokens/s,
 * load time on the first call, and the memory Ollama reports for the loaded
 * model (`/api/ps`: total and on the GPU).
 */
import { Ollama } from "ollama";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const QUESTIONS = ["Where did you study?", "What databases have you used?", "Tell me about your digital twin project"];

async function main() {
  const models = (arg("--models") ?? "llama3.2:3b-instruct-q4_K_M,llama3.2:3b-instruct-q8_0").split(",");
  const runs = Number(arg("--runs") ?? 3);
  const numCtx = Number(arg("--ctx") ?? 8192);
  const host = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
  const ollama = new Ollama({ host });
  const { VectorStore } = await import("../memory/vector_store");
  const { buildPrompt } = await import("../model/prompts/chat_prompt");
  const store = new VectorStore();
  await store.load();
  const prompts = [];
  for (const q of QUESTIONS) {
    const res = await store.search(q, 10, { viewer: "public" });
    const chunks = res.slice(0, 5).map((r, j) => ({ id: `c${j + 1}`, source: String(r.doc.metadata?.source ?? "unknown"), content: r.doc.content }));
    const p = buildPrompt({ mode: "default", chunks, conversation: [{ role: "user", content: q }] });
    prompts.push([{ role: "system", content: p.system }, ...p.messages]);
  }
  const ns = (x?: number) => (x ?? 0) / 1e9;
  for (const model of models) {
    await ollama.generate({ model, prompt: "", keep_alive: 0 }).catch(() => {}); // unload
    const rows = [];
    for (let r = 0; r < runs; r++) {
      for (const messages of prompts) {
        const res = await ollama.chat({ model, messages, stream: false, think: false, options: { num_ctx: numCtx, temperature: 0, num_predict: 200 } });
        rows.push({
          load: ns(res.load_duration),
          promptTokens: res.prompt_eval_count,
          prefillTps: res.prompt_eval_count / ns(res.prompt_eval_duration),
          genTps: res.eval_count / ns(res.eval_duration),
        });
      }
    }
    const ps = (await ollama.ps()).models.find((m) => [model, `${model}:latest`].includes(m.name));
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const warm = rows.slice(1);
    console.log(
      JSON.stringify({
        model,
        promptTokens: Math.round(mean(rows.map((r) => r.promptTokens))),
        loadS: +rows[0].load.toFixed(2),
        prefillTps: Math.round(mean(warm.map((r) => r.prefillTps))),
        genTps: +mean(warm.map((r) => r.genTps)).toFixed(1),
        memoryGB: ps ? +(ps.size / 1e9).toFixed(2) : null,
        onGpuGB: ps ? +(ps.size_vram / 1e9).toFixed(2) : null,
        numCtx,
      }),
    );
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
