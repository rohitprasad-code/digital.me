/**
 * End-to-end eval with a regression gate, for local runs and CI.
 *   npm run eval:smoke   # the 20 questions in eval/smoke.json
 *   npm run eval         # all 50
 * Options: --pause <s> between questions (rate limits), --judge <provider>,
 * --update-baseline to store this run's scores as the new baseline.
 *
 * For each question it calls the chat route handler directly (no server
 * needed), grades the answer with the day-4 judge, and scores retrieval
 * recall@10 against the gold chunks. The scores are compared with
 * eval/baseline.json; a drop of more than 5 points fails the run (exit 1).
 * A Markdown report goes to stdout and to $GITHUB_STEP_SUMMARY when set.
 */
import { ownerHeaders } from "./owner";
import { stripCitations } from "../model/middleware/citations";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { matchesGold, type GoldChunk } from "./gold";
import { mean, recallAt } from "./metrics";
import { judge } from "./judge";

// Evals measure retrieval over all of memory, as the owner sees it.
const OWNER = { viewer: "owner" as const };

export const MAX_DROP = 0.05;
/** Above this share of unanswered questions the run is inconclusive, not scored. */
export const MAX_UNANSWERED = 0.1;

/** The app reports "unknown" when no provider produced the answer. */
export function answered(model: string | null): boolean {
  return !!model && model !== "unknown";
}

export function inconclusive(set: string, ids: string[], total: number): string {
  return [
    `## Eval (${set}): INCONCLUSIVE`,
    "",
    `${ids.length} of ${total} questions got no answer from any model (rate limit or outage): ${ids.join(", ")}.`,
    "This is not a quality regression; rerun when the provider is available.",
  ].join("\n") + "\n";
}

export interface Scores {
  n: number;
  recall10: number;
  correct: number;
}

export interface Check {
  metric: "recall10" | "correct";
  baseline: number;
  now: number;
  delta: number;
  status: "regressed" | "improved" | "same";
}

/** Compares two runs; only a drop larger than maxDrop counts as a regression. */
export function compare(baseline: Scores, now: Scores, maxDrop = MAX_DROP): { pass: boolean; checks: Check[] } {
  const checks = (["recall10", "correct"] as const).map((metric) => {
    const delta = now[metric] - baseline[metric];
    const status: Check["status"] = delta < -maxDrop - 1e-9 ? "regressed" : delta > maxDrop + 1e-9 ? "improved" : "same";
    return { metric, baseline: baseline[metric], now: now[metric], delta, status };
  });
  return { pass: checks.every((c) => c.status !== "regressed"), checks };
}

export function report(set: string, checks: Check[], pass: boolean, failures: string[]): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const sign = (x: number) => `${x >= 0 ? "+" : ""}${Math.round(x * 100)}`;
  const icon = { regressed: "❌", improved: "⬆️", same: "✅" };
  const lines = [
    `## Eval (${set}): ${pass ? "passed" : "FAILED"}`,
    "",
    "| Metric | Baseline | This run | Change (points) | |",
    "|---|---|---|---|---|",
    ...checks.map((c) => `| ${c.metric} | ${pct(c.baseline)} | ${pct(c.now)} | ${sign(c.delta)} | ${icon[c.status]} |`),
    "",
    `A drop of more than ${MAX_DROP * 100} points fails the check.`,
  ];
  if (checks.some((c) => c.status === "improved"))
    lines.push("", "Scores improved: if the change is intended, run with `--update-baseline` and commit `eval/baseline.json`.");
  if (failures.length) lines.push("", "**Wrong answers:**", ...failures.map((f) => `- ${f}`));
  return lines.join("\n") + "\n";
}

interface Question {
  id: string;
  question: string;
  gold_answer: string;
  category: string;
  gold_chunks?: GoldChunk[];
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};

/** Retries a call that throws (e.g. Gemini 503 "high demand"), waiting 30, 60, then 120 s. */
export async function withBackoff<T>(fn: () => Promise<T>, waitsMs = [30_000, 60_000, 120_000]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= waitsMs.length) throw e;
      console.error(`retrying in ${waitsMs[i] / 1000}s after: ${String(e).slice(0, 120)}`);
      await new Promise((r) => setTimeout(r, waitsMs[i]));
    }
  }
}

/** True when the answer came from the same provider that will judge it. */
export function answeredByJudge(model: string | null, judgeProvider: string): boolean {
  return !!model && model.split("/")[0] === judgeProvider;
}

async function ask(POST: (req: Request) => Promise<Response>, question: string) {
  const req = new Request("http://eval.local/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...ownerHeaders() },
    body: JSON.stringify({ messages: [{ role: "user", content: question }] }),
  });
  const res = await POST(req);
  const sources = JSON.parse(decodeURIComponent(res.headers.get("x-sources") ?? "%5B%5D")) as { source: string }[];
  const citations = JSON.parse(res.headers.get("x-citations") ?? "null") as { validRate: number; uncited: number } | null;
  return { answer: await res.text(), model: res.headers.get("x-model"), status: res.status, sources, citations };
}

async function main() {
  const set = arg("--set") ?? "smoke";
  const pauseMs = Number(arg("--pause") ?? 0) * 1000;
  const judgeName = arg("--judge") ?? "gemini";
  const { POST } = await import("../app/api/chat/route");
  const { VectorStore } = await import("../memory/vector_store");
  const { getSingleProvider } = await import("../model/providers/provider");
  const judgeProvider = getSingleProvider(judgeName);
  const store = new VectorStore();

  let questions: Question[] = readFileSync("eval/questions.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  if (set === "smoke") {
    const ids = new Set(JSON.parse(readFileSync("eval/smoke.json", "utf8")).ids);
    questions = questions.filter((q) => ids.has(q.id));
  }

  const me = JSON.parse(readFileSync("public/codes/me.json", "utf8"));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { email, phone, ...publicProfile } = me.profile;
  const profile = JSON.stringify({ ...me, profile: publicProfile });

  const recalls: number[] = [];
  const correct: number[] = [];
  const failures: string[] = [];
  // One row per question; --label <name> saves them under eval/results/runs/.
  const label = arg("--label");
  const rows: { id: string; category: string; model: string | null; correct: boolean | null; faithful: boolean | null; reason: string; answer: string }[] = [];
  const infraFailures: string[] = [];
  // Citation accuracy (reported, not gated): how many cited ids were real
  // context chunks, and how many cited chunks came from a gold source.
  const citeValid: number[] = [];
  const citeGold: number[] = [];
  let uncited = 0;
  for (const q of questions) {
    const results = await store.search(q.question, 10, OWNER);
    if (q.gold_chunks?.length) {
      const gold = q.gold_chunks;
      const hits = results.map(({ doc }) => gold.flatMap((g, gi) => (matchesGold(doc, g) ? [gi] : [])));
      recalls.push(recallAt(hits, gold.length, 10));
    }
    const a = await ask(POST as unknown as (r: Request) => Promise<Response>, q.question);
    if (!answered(a.model)) {
      // Every provider failed (e.g. a daily token limit) and the app sent its
      // canned refusal. That says nothing about answer quality.
      infraFailures.push(q.id);
      console.error(`${q.id} no model answered (${a.model}); not scored`);
      if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
      continue;
    }
    if (answeredByJudge(a.model, judgeName)) {
      // A judge grading its own model's answer inflates the score.
      throw new Error(`${q.id} was answered by ${a.model}, the judge's provider; set LLM_FALLBACK=off`);
    }
    if (a.citations) {
      citeValid.push(a.citations.validRate);
      uncited += a.citations.uncited;
    }
    if (q.gold_chunks?.length && a.sources.length) {
      const goldSources = new Set(q.gold_chunks.map((g) => g.source));
      citeGold.push(a.sources.filter((s) => goldSources.has(s.source)).length / a.sources.length);
    }
    const evidence = `<profile>${profile}</profile>\n` + results.map((c) => `<chunk>${c.doc.content}</chunk>`).join("\n");
    const v = await withBackoff(() =>
      judge(judgeProvider, { question: q.question, goldAnswer: q.gold_answer, answer: stripCitations(a.answer), evidence }),
    ).catch((e) => ({ ok: false as const, error: String(e).slice(0, 200) }));
    // A judge failure counts as wrong: a gate that skips what it can't grade could pass on nothing.
    const ok = v.ok && v.data.correct;
    correct.push(ok ? 1 : 0);
    if (!ok) failures.push(`${q.id} [${q.category}] ${q.question}: ${v.ok ? v.data.reason : `judge failed: ${v.error}`}`);
    rows.push({
      id: q.id,
      category: q.category,
      model: a.model,
      correct: v.ok ? v.data.correct : null, // null: the judge failed
      faithful: v.ok ? v.data.faithful : null,
      reason: v.ok ? v.data.reason : `judge failed: ${v.error}`,
      answer: a.answer,
    });
    if (label) {
      // Written after every question, so a run that is cut short keeps its grades.
      mkdirSync("eval/results/runs", { recursive: true });
      writeFileSync(`eval/results/runs/${label}.json`, JSON.stringify({ label, set, judge: judgeName, date: new Date().toISOString(), rows }, null, 2));
    }
    console.error(`${q.id} ${a.model} correct=${ok} faithful=${v.ok ? v.data.faithful : "?"}`);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
  }

  if (infraFailures.length > MAX_UNANSWERED * questions.length) {
    const md = inconclusive(set, infraFailures, questions.length);
    console.log(md);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
    writeFileSync("eval-report.md", md);
    return 2;
  }
  console.log(
    `Citations: valid ${citeValid.length ? mean(citeValid).toFixed(2) : "n/a"}, from a gold source ${citeGold.length ? mean(citeGold).toFixed(2) : "n/a"} (${citeGold.length} answers cited), ${uncited} uncited factual sentences`,
  );
  const now: Scores = { n: correct.length, recall10: mean(recalls), correct: mean(correct) };
  const BASE = "eval/baseline.json";
  const baselines = existsSync(BASE) ? JSON.parse(readFileSync(BASE, "utf8")) : {};
  if (process.argv.includes("--update-baseline") || !baselines[set]) {
    baselines[set] = { ...now, date: new Date().toISOString().slice(0, 10) };
    writeFileSync(BASE, JSON.stringify(baselines, null, 2) + "\n");
    console.log(`Stored ${set} baseline: ${JSON.stringify(now)}`);
    return 0;
  }
  const { pass, checks } = compare(baselines[set], now);
  const md = report(set, checks, pass, failures);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  writeFileSync("eval-report.md", md);
  return pass ? 0 : 1;
}

if (process.argv[1]?.endsWith("run.ts")) main().then((code) => process.exit(code));
