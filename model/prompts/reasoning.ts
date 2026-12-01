/**
 * Chain of thought for multi-step questions (adding up dates, comparing,
 * counting across jobs or projects). The model reasons inside <thinking>,
 * puts the reply in <answer>, and only the answer reaches the user.
 */

export const REASONING_NOTE =
  "This question needs several steps. First work it out inside <thinking></thinking>: list the relevant facts from the <profile> and <context> with their dates, then do the arithmetic or comparison one step at a time. Then give only the final reply inside <answer></answer>, written for the user.";

const MULTI_STEP = [
  /\bhow (many|long|much)\b/i,
  /\b(total|in total|altogether|combined|across|sum)\b/i,
  /\b(compare|comparison|versus|vs\.?|difference|gap|between)\b/i,
  /\b(longest|shortest|most|least|first|earliest|latest|before|after)\b/i,
  /\b(years?|months?) (of|since|after|before)\b/i,
];

/** Cheap gate so only questions that need reasoning pay for it. */
export function needsReasoning(question: string): boolean {
  return MULTI_STEP.some((re) => re.test(question));
}

/**
 * Removes reasoning from a model reply. Keeps the <answer> body if there is
 * one; otherwise drops <thinking>/<think> blocks, including one the model
 * opened and never closed.
 */
export function stripThinking(text: string): string {
  const answer = text.match(/<answer>([\s\S]*?)(<\/answer>|$)/i);
  if (answer) return answer[1].trim();
  return text
    .replace(/<(thinking|think)>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(thinking|think)>[\s\S]*$/i, "")
    .trim();
}
