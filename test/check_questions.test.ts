import { describe, it, expect } from "vitest";
import { checkQuestions } from "../eval/check_questions";

const q = (id: string, question: string, category = "fact", source = "resume") =>
  JSON.stringify({ id, question, gold_answer: "x", category, source, gold_chunks: [] });

describe("checkQuestions", () => {
  it("reports bad JSON, missing fields, unknown tags and duplicates as errors", () => {
    const { errors } = checkQuestions(
      [
        "{not json",
        JSON.stringify({ id: "a", question: "Q?", category: "fact", source: "resume", gold_chunks: [] }),
        q("b", "Where?", "trivia"),
        q("c", "Where do you work?", "fact", "linkedin"),
        q("c", "where do you WORK"),
      ].join("\n"),
    );
    expect(errors).toEqual([
      "line 1: not valid JSON",
      'line 2: missing "gold_answer"',
      'line 3: unknown category "trivia"',
      'line 4: unknown source "linkedin"',
      'line 5: duplicate id "c"',
      'line 5: duplicate question "where do you WORK"',
    ]);
  });

  it("requires gold_chunks with a source and snippet", () => {
    const base = { id: "a", question: "Q?", gold_answer: "x", category: "fact", source: "resume" };
    expect(checkQuestions(JSON.stringify(base)).errors).toEqual([
      'line 1: missing "gold_chunks" (use [] when nothing should be retrieved)',
    ]);
    expect(checkQuestions(JSON.stringify({ ...base, gold_chunks: [{ source: "me.json", snippet: "" }] })).errors).toEqual([
      'line 1: each gold chunk needs "source" and a non-empty "snippet"',
    ]);
  });

  it("lists coverage gaps as warnings, not errors", () => {
    const { errors, warnings } = checkQuestions(q("a", "Where do you work?"));
    expect(errors).toEqual([]);
    expect(warnings).toContain("1/50 questions");
    expect(warnings).toContain('no "time" questions');
    expect(warnings).toContain('source "strava": 0/4 questions');
    expect(warnings).toContain('source "resume": 1/4 questions');
  });
});
