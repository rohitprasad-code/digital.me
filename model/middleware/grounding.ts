import { noteGrounding } from "../../utils/request_stats";
import { status } from "../../utils/status_events";
import { withSpan } from "../../utils/tracing";
import { getLLMProvider, isAbortError } from "../providers/provider";

/** `unchecked`: the check didn't finish in time, so the answer was let through unverified. */
export type GroundingVerdict = { safe: boolean; feedback?: string; unchecked?: boolean };

/**
 * The answer is held until the check finishes, so a rate-limited checker
 * (Groq retrying a 429) used to keep the user waiting 50 s for an answer that
 * was ready in half a second. Past this limit the answer goes out unchecked.
 */
export function groundingTimeoutMs(): number {
  const n = Number(process.env.GROUNDING_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 8000;
}

const UNCLEAR_FEEDBACK = "Response may contain unsupported claims.";

/**
 * Reads the checker's verdict even when the model doesn't follow the
 * "verdict only" instruction. Models often reason first ("Everything is
 * grounded.\nSAFE"), wrap the verdict in markdown (**SAFE**), or emit a
 * <think> block. A startsWith check treated all of those as unsafe and
 * triggered a needless correction loop.
 *
 * The last line that starts with a verdict wins, because reasoning models
 * put their conclusion at the end.
 */
export function parseVerdict(raw: string): GroundingVerdict {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const lines = text
    .split("\n")
    .map((l) => l.replace(/[*_`#>]/g, "").trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const unsafe = line.match(/^(?:verdict:\s*)?UNSAFE\s*[:\-–]?\s*(.*)$/i);
    if (unsafe) {
      return { safe: false, feedback: unsafe[1].trim() || UNCLEAR_FEEDBACK };
    }
    if (/^(?:verdict:\s*)?SAFE\b/i.test(line)) {
      return { safe: true };
    }
  }

  // No verdict line: fall back to a verdict anywhere in the text, UNSAFE first.
  const anyUnsafe = text.match(/\bUNSAFE\s*:\s*([^\n]+)/i);
  if (anyUnsafe) return { safe: false, feedback: anyUnsafe[1].trim() };
  if (/\bSAFE\b/.test(text)) return { safe: true };

  return { safe: false, feedback: UNCLEAR_FEEDBACK };
}

export function verifyGrounding(
  context: string,
  response: string,
  providerName?: string,
  question?: string,
  signal?: AbortSignal,
): Promise<GroundingVerdict> {
  return withSpan("grounding.check", { "openinference.span.kind": "EVALUATOR", "grounding.provider": providerName ?? "default" }, async (span) => {
    status("Checking the facts…");
    // GROUNDING=off skips the check (for experiments that measure the answer alone).
    const verdict: GroundingVerdict =
      process.env.GROUNDING === "off"
        ? { safe: true, unchecked: true, feedback: "Not checked: GROUNDING=off." }
        : await checkGrounding(context, response, providerName, question, signal);
    noteGrounding(verdict.unchecked ? "UNCHECKED" : verdict.safe ? "SAFE" : "UNSAFE");
    span.set({
      "grounding.verdict": verdict.unchecked ? "UNCHECKED" : verdict.safe ? "SAFE" : "UNSAFE",
      "grounding.feedback": verdict.feedback,
    });
    return verdict;
  });
}

async function checkGrounding(
  context: string,
  response: string,
  providerName?: string,
  question?: string,
  signal?: AbortSignal
): Promise<GroundingVerdict> {
  if (!context || !context.trim()) {
    return { safe: true };
  }

  // GROUNDING_PROVIDER moves the check to another provider's quota. The
  // nightly eval sets it: answers plus checks on one Groq model needed
  // ~250k tokens for 50 questions, over Groq's 200k-per-day free limit.
  const provider = getLLMProvider(process.env.GROUNDING_PROVIDER || providerName);

  // The checker must see the question. Without it, a correct rebuttal like
  // "I work in Pune, not Bangalore" was flagged because "Bangalore" isn't in
  // the context, even though it came from the user's false premise.
  const questionBlock = question?.trim()
    ? `\nUser's Question:\n${question.trim()}\n`
    : "";

  const systemPrompt = `You are a strict factual grounding checker. Your job is to verify if the Assistant's Response is fully grounded in and supported by the provided Context.
Analyze each claim in the response carefully.

Guidelines:
- Do not flag natural conversational bridge assumptions as unsafe (e.g., assuming the user is on their Mac/computer when the context shows active desktop apps like 'Brave Browser', or using default pronouns/names).
- Only flag concrete factual contradictions or entirely unsupported specific external facts (like claiming a job, project, or sport activity not supported by the context).
- Statements about what the assistant can help with are not factual claims: declining an off-topic request ("I can only talk about my work and life"), saying information isn't available ("I don't have that in my records"), or suggesting another topic is SAFE, as long as any facts it mentions are supported.
- Names, places, numbers or companies that come from the User's Question are not hallucinations when the response repeats them to deny or correct them (e.g., "I work in Pune, not Bangalore" or "I haven't worked at Infosys"). Only the response's own positive claims must be supported by the Context.

Context:
${context}
${questionBlock}
Assistant's Response:
${response}

Respond in the following format:
If the response is fully supported and contains no hallucinations or outside info, output:
SAFE

If the response contains any facts, years, technologies, stats, or assertions NOT supported by the Context, output:
UNSAFE: <1-sentence description of the hallucinated or unsupported fact>

Do not include any other text, reasoning, or markdown. Output only the exact required prefix.`;

  const timeout = AbortSignal.timeout(groundingTimeoutMs());
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const result = await provider.chat([
      { role: "system", content: systemPrompt },
      { role: "user", content: "Verify if the Assistant's Response is fully grounded in and supported by the provided Context." }
    ], { temperature: 0, signal: combined });

    return parseVerdict(result.content);
  } catch (error) {
    // Only the client hanging up cancels the request; our own time limit doesn't.
    if (signal && isAbortError(error, signal)) throw error;
    if (timeout.aborted) {
      console.warn(`Grounding check timed out after ${groundingTimeoutMs()}ms; answer sent unchecked.`);
      return { safe: true, unchecked: true, feedback: "Not checked: the grounding check timed out." };
    }
    console.error("Grounding check failed:", error);
    return { safe: true, unchecked: true, feedback: "Not checked: the grounding check failed." };
  }
}
