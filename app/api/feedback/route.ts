import { NextRequest } from "next/server";
import { z } from "zod";
import { VectorStore } from "@/memory/vector_store";
import { allowFeedback, findAnswer, thumbsDownNote } from "@/memory/feedback";
import { annotateTrace } from "@/utils/tracing";
import { recordFeedback } from "@/memory/quality";
import { logger } from "@/utils/logger";

const vectorStore = new VectorStore();

const Body = z.object({
  traceId: z.string().regex(/^[0-9a-f]{32}$/),
  rating: z.enum(["up", "down"]),
  comment: z.string().trim().max(1000).optional(),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * POST { traceId, rating: "up" | "down", comment? }
 * Scores the answer's trace in Phoenix; a 👎 also adds the question and answer
 * to the hallucination log for review (and later, an eval case).
 */
export async function POST(req: NextRequest) {
  const client = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (!allowFeedback(client)) return json({ error: "Too much feedback; try again later." }, 429);

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid feedback." }, 400);
  const { traceId, rating, comment } = parsed.data;

  const record = findAnswer(traceId);
  if (!record) return json({ error: "That answer has expired; feedback is kept for 2 hours." }, 404);
  if (record.rating) return json({ ok: true, alreadyRated: record.rating });
  record.rating = rating;

  recordFeedback(traceId, rating);
  const scored = await annotateTrace(traceId, "user_feedback", {
    label: rating === "up" ? "thumbs_up" : "thumbs_down",
    score: rating === "up" ? 1 : 0,
    explanation: comment,
  });

  if (rating === "down") {
    await vectorStore.logHallucination(record.question, record.answer, false, thumbsDownNote(traceId, comment));
  }
  logger.log(`Feedback /${rating}: trace=${traceId} scored=${scored}${comment ? " with comment" : ""}`);
  return json({ ok: true, scored });
}
