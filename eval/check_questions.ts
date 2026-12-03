/**
 * Checks eval/questions.jsonl before it is used to score anything.
 *   npx tsx eval/check_questions.ts
 */
import { readFileSync } from "node:fs";

export const CATEGORIES = ["fact", "multi-hop", "time", "no-answer", "false-premise", "persona"] as const;
export const SOURCES = ["resume", "me.json", "github", "strava", "none"] as const;
const MIN_QUESTIONS = 50;
const MIN_PER_SOURCE = 4;

export interface Question {
  id: string;
  question: string;
  gold_answer: string;
  category: (typeof CATEGORIES)[number];
  source: (typeof SOURCES)[number];
  gold_chunks: { source: string; snippet: string }[];
}

export function checkQuestions(text: string): { questions: Question[]; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const questions: Question[] = [];
  const ids = new Set<string>();
  const texts = new Set<string>();

  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const at = `line ${i + 1}`;
    let q: Question;
    try {
      q = JSON.parse(line);
    } catch {
      errors.push(`${at}: not valid JSON`);
      return;
    }
    for (const field of ["id", "question", "gold_answer", "category", "source"] as const) {
      if (typeof q[field] !== "string" || !q[field].trim()) errors.push(`${at}: missing "${field}"`);
    }
    if (q.category && !CATEGORIES.includes(q.category)) errors.push(`${at}: unknown category "${q.category}"`);
    if (q.source && !SOURCES.includes(q.source)) errors.push(`${at}: unknown source "${q.source}"`);
    if (ids.has(q.id)) errors.push(`${at}: duplicate id "${q.id}"`);
    const normalized = q.question?.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (normalized && texts.has(normalized)) errors.push(`${at}: duplicate question "${q.question}"`);
    if (!Array.isArray(q.gold_chunks)) {
      errors.push(`${at}: missing "gold_chunks" (use [] when nothing should be retrieved)`);
    } else if (q.gold_chunks.some((g) => typeof g?.source !== "string" || typeof g?.snippet !== "string" || !g.snippet.trim())) {
      errors.push(`${at}: each gold chunk needs "source" and a non-empty "snippet"`);
    }
    if (q.category === "no-answer" && q.gold_chunks?.length) warnings.push(`${at}: no-answer question with gold chunks`);
    if (q.category === "no-answer" && q.source !== "none") warnings.push(`${at}: no-answer question with source "${q.source}"`);
    ids.add(q.id);
    texts.add(normalized);
    questions.push(q);
  });

  if (questions.length < MIN_QUESTIONS) {
    warnings.push(`${questions.length}/${MIN_QUESTIONS} questions`);
  }
  for (const c of CATEGORIES) {
    if (!questions.some((q) => q.category === c)) warnings.push(`no "${c}" questions`);
  }
  for (const s of SOURCES.filter((s) => s !== "none")) {
    const n = questions.filter((q) => q.source === s).length;
    if (n < MIN_PER_SOURCE) warnings.push(`source "${s}": ${n}/${MIN_PER_SOURCE} questions`);
  }
  return { questions, errors, warnings };
}

function table(questions: Question[], key: "category" | "source", values: readonly string[]): string {
  return values.map((v) => `${v}=${questions.filter((q) => q[key] === v).length}`).join("  ");
}

if (require.main === module) {
  const path = process.argv[2] ?? "eval/questions.jsonl";
  const { questions, errors, warnings } = checkQuestions(readFileSync(path, "utf8"));
  console.log(`${questions.length} questions in ${path}`);
  console.log(`  by category: ${table(questions, "category", CATEGORIES)}`);
  console.log(`  by source:   ${table(questions, "source", SOURCES)}`);
  for (const e of errors) console.log(`ERROR  ${e}`);
  for (const w of warnings) console.log(`TODO   ${w}`);
  if (errors.length === 0 && warnings.length === 0) console.log("Ready.");
  process.exit(errors.length ? 1 : 0);
}
