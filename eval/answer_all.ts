/**
 * Asks every question in eval/questions.jsonl through the running app (full
 * pipeline: routing, retrieval, prompt, generation, grounding check) and
 * appends each answer to eval/results/answers.jsonl. Already-answered ids are
 * skipped, so an interrupted run resumes.
 *   npx tsx eval/answer_all.ts [--url http://localhost:7002] [--only groq] [--pause 20]
 * --only keeps only answers from that provider (others are retried next run);
 * --pause waits N seconds between questions to stay under rate limits.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { Agent, fetch } from "undici";

// A local model can take several minutes; the default 5-minute header timeout
// would kill the request while the app is still answering.
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

const i = process.argv.indexOf("--url");
const URL_ = i === -1 ? "http://localhost:7002" : process.argv[i + 1];
const arg = (name: string) => {
  const j = process.argv.indexOf(name);
  return j === -1 ? undefined : process.argv[j + 1];
};
const ONLY = arg("--only");
const PAUSE_MS = Number(arg("--pause") ?? 0) * 1000;
const OUT = "eval/results/answers.jsonl";

const questions: { id: string; question: string }[] = readFileSync("eval/questions.jsonl", "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

async function main() {
  mkdirSync("eval/results", { recursive: true });
  const done = new Set(
    existsSync(OUT)
      ? readFileSync(OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).id)
      : [],
  );
  for (const q of questions.filter((q) => !done.has(q.id))) {
    const t0 = Date.now();
    let res;
    try {
      res = await fetch(`${URL_}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-auth-passcode": "developer" },
        body: JSON.stringify({ messages: [{ role: "user", content: q.question }] }),
        dispatcher,
      });
    } catch (e) {
      console.error(`${q.id} request failed, will retry on the next run: ${e}`);
      continue;
    }
    const answer = await res.text();
    const row = { id: q.id, answer, model: res.headers.get("x-model"), ms: Date.now() - t0, status: res.status };
    if (PAUSE_MS) await new Promise((r) => setTimeout(r, PAUSE_MS));
    if (res.status !== 200 || (ONLY && !row.model?.startsWith(ONLY + "/"))) {
      console.error(`${q.id} skipped (status ${res.status}, model ${row.model}), will retry on the next run`);
      continue;
    }
    appendFileSync(OUT, JSON.stringify(row) + "\n");
    console.log(`${q.id} ${row.ms}ms ${row.model} → ${answer.slice(0, 90).replace(/\n/g, " ")}`);
  }
}

main();
