/**
 * Nightly online evaluation: grades a random sample of the last day's real
 * answers and records the scores next to the answers' other metrics.
 *
 *   npm run judge:online            # 20 answers from the last 24 hours
 *   npm run judge:online -- --n 5 --hours 72
 *
 * Live questions have no gold answer, so the judge checks what it can see:
 * is every claim supported by the context the answer was given (faithful),
 * and did it answer instead of declining when the context had the answer
 * (answered). JUDGE_PROVIDER picks the judge (default gemini); there is no
 * fallback, so the judge never silently becomes the model it is grading.
 */
import { z } from "zod";
import { chatJson } from "../model/structured";
import { getSingleProvider } from "../model/providers/provider";
import { readEvents, recordJudge, type AnswerEvent } from "../memory/quality";
import { buildGroundingContext } from "../model/middleware/grounding_context";
import { redact } from "../utils/redact";

export const OnlineVerdict = z.object({
  reason: z.string().min(1),
  faithful: z.boolean(),
  answered: z.boolean(),
});

export const ONLINE_JUDGE_PROMPT = `You grade answers from a "digital twin" chatbot that answers as its owner, in the first person, using only the context it was given.

Rubric:
- faithful: true if every factual claim about the owner in the answer is supported by the context (the [Profile] block counts). A refusal or "I don't have that" is faithful. Any invented detail (date, employer, number, opinion) makes it false.
- answered: true if the answer addresses the question. If the context holds the answer but the reply says it doesn't know, answered is false. If the context really lacks the answer, declining counts as answered. Small talk answered politely counts as answered.

First write a one- or two-sentence reason, then the two booleans.
Respond with JSON only: {"reason": "...", "faithful": true|false, "answered": true|false}`;

/** Picks up to n answers from the window that have no judge score yet. */
export function sampleForJudging(events: ReturnType<typeof readEvents>, n: number, random = Math.random): AnswerEvent[] {
  const judged = new Set(events.filter((e) => e.type === "judge").map((e) => e.traceId));
  const pool = events.filter((e): e is AnswerEvent => e.type === "answer" && !judged.has(e.traceId) && !!e.answer);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(name);
  const n = i === -1 ? NaN : Number(process.argv[i + 1]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function main() {
  const n = arg("--n", 20);
  const hours = arg("--hours", 24);
  const judgeName = process.env.JUDGE_PROVIDER || "gemini";
  const provider = getSingleProvider(judgeName);
  const sample = sampleForJudging(readEvents(Date.now() - hours * 3_600_000), n);
  let faithful = 0;
  let answered = 0;
  let failed = 0;
  console.log(`Judging ${sample.length} answer(s) with ${judgeName}...`);
  for (const a of sample) {
    try {
      const result = await chatJson(
        provider,
        [
          { role: "system", content: ONLINE_JUDGE_PROMPT },
          {
            role: "user",
            // Same evidence the grounding check uses: the profile (which the
            // system prompt embeds) plus what was retrieved and fetched live.
            content: `<context>\n${redact(buildGroundingContext(a.context || "(no context retrieved)", []))}\n</context>\n\n<question>${a.question}</question>\n<answer>${a.answer}</answer>`,
          },
        ],
        OnlineVerdict,
        // A stuck provider call must not hang the nightly job.
        { temperature: 0, label: "online-judge", signal: AbortSignal.timeout(60_000) },
      );
      if (!result.ok) throw new Error(result.error);
      const v = result.data;
      recordJudge(a.traceId, { ...v, judge: judgeName });
      faithful += v.faithful ? 1 : 0;
      answered += v.answered ? 1 : 0;
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`Judge failed for ${a.traceId}: ${msg.split("\n")[0].slice(0, 200)}`);
    }
  }
  const done = sample.length - failed;
  console.log(
    `Online judge (${judgeName}): ${done}/${sample.length} graded from the last ${hours}h; ` +
      `faithful ${done ? Math.round((faithful / done) * 100) : 0}%, answered ${done ? Math.round((answered / done) * 100) : 0}%`,
  );
  process.exit(0);
}

if (require.main === module) main();
