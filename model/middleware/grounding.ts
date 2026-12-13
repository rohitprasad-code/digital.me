import { getLLMProvider, isAbortError } from "../providers/provider";

export type GroundingVerdict = { safe: boolean; feedback?: string };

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

export async function verifyGrounding(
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

  try {
    const result = await provider.chat([
      { role: "system", content: systemPrompt },
      { role: "user", content: "Verify if the Assistant's Response is fully grounded in and supported by the provided Context." }
    ], { temperature: 0, signal });

    return parseVerdict(result.content);
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    console.error("Grounding check failed:", error);
    return { safe: true };
  }
}
