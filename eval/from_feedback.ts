/**
 * Turns 👎 answers into candidate eval cases.
 *
 *   npx tsx -r dotenv/config eval/from_feedback.ts dotenv_config_path=.env.local
 *
 * Reads hallucination log rows written by the 👎 button and appends new ones
 * to eval/feedback_cases.jsonl with an empty gold_answer. A case joins the
 * real test set only after its gold answer is written and it is moved into
 * questions.jsonl by hand: the visitor's complaint says the answer was wrong,
 * not what the right answer is.
 */
import fs from "fs";
import path from "path";
import { VectorStore, type HallucinationLog } from "../memory/vector_store";
import { THUMBS_DOWN_PREFIX } from "../memory/feedback";

export interface FeedbackCase {
  id: string;
  question: string;
  bad_answer: string;
  comment: string;
  gold_answer: string;
  category: "feedback";
  source: "user-feedback";
  trace_id: string;
  created_at: string;
}

/** Builds cases from 👎 rows, skipping ids already in the file. */
export function feedbackCases(rows: HallucinationLog[], existingIds: Set<string>): FeedbackCase[] {
  const out: FeedbackCase[] = [];
  for (const row of rows) {
    if (!row.feedback?.startsWith(THUMBS_DOWN_PREFIX)) continue;
    const traceId = /\(trace ([0-9a-f]{32})\)$/.exec(row.feedback)?.[1] ?? "";
    const id = `fb-${(traceId || row.id).slice(0, 12)}`;
    if (existingIds.has(id)) continue;
    existingIds.add(id);
    const comment = row.feedback
      .slice(THUMBS_DOWN_PREFIX.length)
      .replace(/\s*\(trace [0-9a-f]{32}\)$/, "")
      .replace(/^:\s*/, "");
    out.push({
      id,
      question: row.query,
      bad_answer: row.response,
      comment,
      gold_answer: "",
      category: "feedback",
      source: "user-feedback",
      trace_id: traceId,
      created_at: row.createdAt,
    });
  }
  return out;
}

async function main() {
  const file = path.join(__dirname, "feedback_cases.jsonl");
  const existing = fs.existsSync(file)
    ? new Set(
        fs.readFileSync(file, "utf-8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as FeedbackCase).id),
      )
    : new Set<string>();
  const rows = await new VectorStore().getHallucinations();
  const cases = feedbackCases(rows, existing);
  if (cases.length) fs.appendFileSync(file, cases.map((c) => JSON.stringify(c)).join("\n") + "\n");
  console.log(`${cases.length} new feedback case(s) → ${path.relative(process.cwd(), file)} (${existing.size} total)`);
  process.exit(0);
}

if (require.main === module) main();
