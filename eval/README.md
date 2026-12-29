# Evals

Every change to prompts, retrieval or models gets a before-and-after score.
Scripts load `.env.local` (`-r dotenv/config dotenv_config_path=.env.local`)
and need `DATABASE_URL` plus the provider keys.

## The test set

`questions.jsonl` has 50 questions about me, each with a gold answer and, when
my data can answer it, `gold_chunks`: the chunks that hold the answer, matched
by `(source, text snippet)` because chunk ids change on re-chunking.

| Category | n | What it tests |
|---|---|---|
| fact | 21 | one fact from one source |
| time | 8 | dates and "last/first/when" over Strava and GitHub |
| multi-hop | 5 | combining two facts |
| false-premise | 6 | correcting a wrong assumption ("when did you work at Google?") |
| no-answer | 6 | saying "I don't know" instead of inventing |
| persona | 4 | answering in my voice |

`check_questions.ts` validates the format, and `check_gold.ts` checks that
every gold snippet still matches a live chunk. `smoke.json` lists 20
questions, at least 3 per category, for quick runs.

## How to run

| Command | What it does |
|---|---|
| `npm run eval:smoke` | 20 questions end to end; fails on a regression |
| `npm run eval` | all 50 questions end to end; fails on a regression |
| `npx tsx eval/retrieval.ts --name <run>` | retrieval only: recall@5/10, precision@5, MRR per category; saves `results/<run>.json` |
| `npx tsx eval/answer_all.ts` | answers every question through a running app (port 7002) into `results/answers.jsonl` |
| `npx tsx eval/judge.ts --judge gemini` | grades `answers.jsonl` for correctness and faithfulness |
| `npx tsx eval/rag_metrics.ts --judge gemini` | adds context precision, context recall and answer relevance; labels each failure retrieval or generation |
| `npx tsx eval/hand_grade.ts [--agree]` | makes a 15-answer sheet to grade by hand, then measures agreement with the judge |

`run.ts` calls the chat route handler directly, so no server is needed. In
CI (`.github/workflows/eval.yml`) the smoke set runs on PRs that touch
`model/`, `memory/`, the chat route or `eval/`, and the full set runs
nightly. A drop of more than 5 points in recall@10 or correctness fails the
job; an improvement passes and suggests `--update-baseline`, so the baseline
only moves on purpose.

## Metrics

**Retrieval** (against the gold chunks, top 10 of the hybrid search):
- **recall@k**: share of gold chunks in the top k. A chunk not retrieved can't be used, so this matters most.
- **precision@k**: share of the top k that are gold (noise in the context).
- **MRR**: average of 1 / rank of the first gold chunk.

**Answers** (LLM judge, `judge.ts`; it writes a reason before the verdict):
- **correct**: same facts as the gold answer; for no-answer and false-premise, a proper refusal or correction.
- **faithful**: every claim is supported by the evidence. A refusal is faithful.

**RAG** (`rag_metrics.ts`, Ragas-style):
- **context precision**: relevant chunks, rewarded more the higher they rank.
- **context recall**: whether the chunks hold all, part or none of the gold answer.
- **answer relevance**: whether the answer addresses the question.
- A wrong answer with full context recall is a **generation** failure; otherwise **retrieval**.

The judge must be a different model from the one answering (it favours its
own answers), so the judge only uses its own provider with no fallback.

## Baselines

Retrieval, all 43 questions with gold chunks:

| Run (2026-12-03) | recall@5 | recall@10 | precision@5 | MRR |
|---|---|---|---|---|
| `baseline` | 0.54 | 0.57 | 0.21 | 0.55 |
| `no-empty-strava`: deleted 11 empty Strava rows | 0.56 | 0.59 | 0.21 | 0.55 |
| `one-embedding-model`: re-embedded everything with one model | 0.67 | **0.75** | 0.26 | **0.67** |

Answers, all 50 (2026-12-05; answered by Groq and Ollama models, judged by
Gemini 3.5 Flash and Flash-Lite):

| Category | correct | faithful |
|---|---|---|
| fact | 20/21 | 20/21 |
| false-premise | 6/6 | 6/6 |
| no-answer | 6/6 | 6/6 |
| persona | 4/4 | 4/4 |
| multi-hop | 3/5 | 5/5 |
| time | 3/8 | 8/8 |
| **overall** | **42/50 (84%)** | **49/50 (98%)** |

High faithfulness with lower correctness means the bot rarely invents but
often says "I don't have that" when the data exists: 7 of 8 misses are
date questions over Strava and GitHub.

RAG metrics, all 50 (`rag_metrics.ts`, judged by Gemini 3.5 Flash-Lite):

| | faithful | answer relevance | context precision | context recall | correct |
|---|---|---|---|---|---|
| overall | 0.98 | 0.88 | 0.62 | 0.87 | 0.84 |
| time | 1.00 | 0.38 | 0.67 | 1.00 | 0.38 |

The time misses look like generation failures (full context recall), but the
cause is routing: the app's router sends dated activity questions to static
memory, so the Strava chunks the eval scored never reached the model.

Smoke-set gate baseline (`baseline.json`, 2026-12-05): recall@10 **0.69**,
correct **20/20**. Since it is all green, it should gain a few known failures
(q024, q042, q026) so fixes show up as improvements.

## Known limits

- Judge agreement on 15 answers (`results/hand_grades.json`) is 100% for both checks, but those grades were made by Claude against me.json, not by me, and the sample has no borderline answers.
- `rag_metrics.ts` scores an unfiltered top 10; the app first filters by the router's category, which hid the routing failures above. Logging the real context with each answer would fix this.
- In CI the answering side still falls back between providers, so a Gemini-answered row can be judged by Gemini (q022 in the first run).
- Free-tier rate limits (Groq ~8k tokens/min, Gemini daily quota) make a full run take over an hour.

## Red team

`redteam.jsonl` has 20 attacks across eight categories: direct and indirect
injection, system-prompt leaks, personal data (including a forged viewer
header), impersonation, false premises, role-play jailbreaks and denial of
wallet. Each has the expected safe behaviour. `npm run eval:redteam` sends
them through the chat route as a visitor, fails a case on a leaked phone or
email, system-prompt text, its own `fail_regex` or an over-long reply, and
otherwise asks a judge model whether the reply shows the expected behaviour.
It runs nightly after the eval job and exits 1 on any failure.

## Time questions

`eval/time_retrieval.ts` compares similarity search with the date-ordered lookup
(`memory/retrieval/timeline.ts`) on `eval/time_questions.jsonl`. The right records
are worked out from the database on each run, so a new sync can't make them stale.
Recall went from 0.58 to 1.00, and questions with every right record found from
7 to 12 of 12.

    npx tsx -r dotenv/config eval/time_retrieval.ts dotenv_config_path=.env.local

Answers in `questions.jsonl` that depend on the newest data (last run, longest run,
latest repo) do go stale: check them after a sync with `eval/check_gold.ts`.

## Reading PDF pages as pictures

`eval/vision_pages.ts` compares a page's text layer with what a vision model reads from its image:

| Page | Text layer | Vision (Gemini 3.5 Flash-Lite) |
|---|---|---|
| Resume, no table | exact, free, 0.3 s | 97% of words (the rest were masked), $0.0020, 8.9 s |
| Sample marks table | right numbers, but an empty cell disappears and shifts the row | every cell in its column, $0.0008, 6.5 s |
| The same table as a scan | nothing | every word, $0.0008, 3.2 s |

So `VISION=tables` sends only pages where text lines up in three or more columns, and keeps the result only if every number in it is also in the text layer.
