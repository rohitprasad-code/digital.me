/**
 * Blind style test: does the voice fine-tune sound more like the owner than
 * the base model with a style prompt, without losing faithfulness?
 *
 *   generate  For each prompt in eval/style_prompts.json, retrieves context once
 *             and answers it with (a) the base model plus a style prompt holding
 *             a few of the owner's own replies from data/finetune/train.jsonl, and
 *             (b) the fine-tuned model with no examples. Both get the same system
 *             prompt and context. Writes eval/results/style/<time>/pairs.json.
 *   rate      Shows each pair as answer 1 / answer 2 in random order and asks which
 *             sounds more like you (1, 2 or = for a tie). Saves ratings.json.
 *   score     Reveals: preference for the fine-tune, and the share of each model's
 *             answers that pass the grounding check against the shared context.
 *
 *   npx tsx -r dotenv/config eval/style_eval.ts dotenv_config_path=.env.local generate \
 *     --base llama3.2:3b-instruct-q4_K_M --tuned llama-digitalme-voice [--examples 3]
 *   npx tsx eval/style_eval.ts rate eval/results/style/<time>
 *   npx tsx -r dotenv/config eval/style_eval.ts dotenv_config_path=.env.local score eval/results/style/<time>
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import readline from "readline/promises";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

export interface Pair {
  prompt: string;
  context: string;
  base: string;
  tuned: string;
  /** true: the tuned answer is shown as answer 1. */
  tunedFirst: boolean;
}

export type Rating = "1" | "2" | "=";

/** Few-shot style note from the owner's own replies. */
export function styleNote(replies: string[]): string {
  if (!replies.length) return "";
  return [
    "Answer in the owner's own voice. These are replies the owner wrote; match their tone, sentence length and word choice, not their content:",
    ...replies.map((r, i) => `<example ${i + 1}>\n${r}\n</example ${i + 1}>`),
  ].join("\n\n");
}

/** Share of decided ratings that preferred the fine-tune; ties count half. */
export function preference(pairs: Pair[], ratings: Rating[]): { tuned: number; base: number; ties: number; share: number } {
  let tuned = 0;
  let base = 0;
  let ties = 0;
  ratings.forEach((r, i) => {
    if (r === "=") ties++;
    else if ((r === "1") === pairs[i].tunedFirst) tuned++;
    else base++;
  });
  const n = tuned + base + ties;
  return { tuned, base, ties, share: n ? (tuned + ties / 2) / n : 0 };
}

async function generate() {
  const baseModel = arg("--base") ?? "llama3.2:3b-instruct-q4_K_M";
  const tunedModel = arg("--tuned") ?? "llama-digitalme-voice";
  const nExamples = Number(arg("--examples") ?? 3);
  const { VectorStore } = await import("../memory/vector_store");
  const { buildPrompt } = await import("../model/prompts/chat_prompt");
  const { getSingleProvider } = await import("../model/providers/provider");
  const store = new VectorStore();
  await store.load();
  const ollama = getSingleProvider("ollama");

  const trainFile = path.join("data", "finetune", "train.jsonl");
  const replies = existsSync(trainFile)
    ? readFileSync(trainFile, "utf8").split("\n").filter(Boolean).slice(0, nExamples).map((l) => JSON.parse(l).messages.at(-1).content as string)
    : [];
  if (!replies.length) console.warn("No data/finetune/train.jsonl: the base model gets no style examples.");

  const { prompts } = JSON.parse(readFileSync("eval/style_prompts.json", "utf8")) as { prompts: string[] };
  const pairs: Pair[] = [];
  for (const [i, q] of prompts.entries()) {
    const results = await store.search(q, 10, { viewer: "public" });
    const chunks = results.slice(0, 5).map((r, j) => ({ id: `c${j + 1}`, source: String(r.doc.metadata?.source ?? "unknown"), content: r.doc.content }));
    const conversation = [{ role: "user" as const, content: q }];
    const plain = buildPrompt({ mode: "default", chunks, conversation });
    const styled = buildPrompt({ mode: "default", chunks, conversation, note: styleNote(replies) });
    const ask = async (model: string, p: typeof plain) =>
      (await ollama.chat([{ role: "system", content: p.system }, ...p.messages], { model })).content.trim();
    const base = await ask(baseModel, styled);
    const tuned = await ask(tunedModel, plain);
    pairs.push({ prompt: q, context: plain.context, base, tuned, tunedFirst: Math.random() < 0.5 });
    console.error(`${i + 1}/${prompts.length} ${q}`);
  }
  const dir = path.join("eval", "results", "style", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "pairs.json"), JSON.stringify({ baseModel, tunedModel, examples: replies.length, pairs }, null, 2));
  console.log(`saved ${dir}/pairs.json — next: npx tsx eval/style_eval.ts rate ${dir}`);
}

async function rate(dir: string) {
  const { pairs } = JSON.parse(readFileSync(path.join(dir, "pairs.json"), "utf8")) as { pairs: Pair[] };
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ratings: Rating[] = [];
  for (const [i, p] of pairs.entries()) {
    const [one, two] = p.tunedFirst ? [p.tuned, p.base] : [p.base, p.tuned];
    console.log(`\n━━━ ${i + 1}/${pairs.length}: ${p.prompt}\n\n[1]\n${one}\n\n[2]\n${two}\n`);
    let a = "";
    while (!["1", "2", "="].includes(a)) a = (await rl.question("Which sounds more like you? 1, 2 or = : ")).trim();
    ratings.push(a as Rating);
  }
  rl.close();
  writeFileSync(path.join(dir, "ratings.json"), JSON.stringify(ratings));
  console.log(`saved ${dir}/ratings.json — next: score ${dir}`);
}

async function score(dir: string) {
  const data = JSON.parse(readFileSync(path.join(dir, "pairs.json"), "utf8")) as { baseModel: string; tunedModel: string; pairs: Pair[] };
  const ratingsFile = path.join(dir, "ratings.json");
  const ratings: Rating[] = existsSync(ratingsFile) ? JSON.parse(readFileSync(ratingsFile, "utf8")) : [];
  const { verifyGrounding } = await import("../model/middleware/grounding");
  const grounded = { base: 0, tuned: 0, checked: 0 };
  for (const p of data.pairs) {
    const [b, t] = [await verifyGrounding(p.context, p.base, "groq", p.prompt), await verifyGrounding(p.context, p.tuned, "groq", p.prompt)];
    if (b.unchecked || t.unchecked) continue;
    grounded.checked++;
    if (b.safe) grounded.base++;
    if (t.safe) grounded.tuned++;
  }
  const result = {
    baseModel: data.baseModel,
    tunedModel: data.tunedModel,
    ...(ratings.length ? { preference: preference(data.pairs, ratings) } : {}),
    faithfulness: {
      checked: grounded.checked,
      base: grounded.checked ? +(grounded.base / grounded.checked).toFixed(2) : null,
      tuned: grounded.checked ? +(grounded.tuned / grounded.checked).toFixed(2) : null,
    },
  };
  writeFileSync(path.join(dir, "score.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}

if (process.argv[1]?.endsWith("style_eval.ts")) {
  const [cmd, dir] = process.argv.slice(2).filter((a) => !a.startsWith("dotenv_config"));
  const run = cmd === "generate" ? generate() : cmd === "rate" && dir ? rate(dir) : cmd === "score" && dir ? score(dir) : Promise.reject(new Error("usage: generate | rate <dir> | score <dir>"));
  run.then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
