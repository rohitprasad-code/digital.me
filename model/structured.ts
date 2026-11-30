import { z } from "zod";
import type { ChatMessage, ChatOptions, LLMProvider } from "./providers/provider";

/**
 * Pulls the JSON value out of a model reply. Models wrap JSON in ```json
 * fences, add a sentence before it, or emit a <think> block, even in JSON
 * mode, so parse the outermost {...} or [...] instead of the raw text.
 */
export function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .trim();
  const starts = [cleaned.indexOf("{"), cleaned.indexOf("[")].filter((i) => i !== -1);
  if (starts.length === 0) return JSON.parse(cleaned); // throws a useful SyntaxError
  const start = Math.min(...starts);
  const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** One line per problem, e.g. `experience.0.role: expected string`. */
export function describeZodError(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

export type ParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/** JSON.parse + schema validation, never throws. */
export function parseWithSchema<T>(text: string, schema: z.ZodType<T>): ParseResult<T> {
  let value: unknown;
  try {
    value = extractJson(text);
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const result = schema.safeParse(value);
  return result.success
    ? { ok: true, data: result.data }
    : { ok: false, error: `JSON does not match the schema: ${describeZodError(result.error)}` };
}

/**
 * Asks for JSON, validates it with `schema`, and if it is invalid sends the
 * exact error back once ("repair loop") before giving up. The caller decides
 * the safe fallback for `{ ok: false }`.
 */
export async function chatJson<T>(
  provider: LLMProvider,
  messages: ChatMessage[],
  schema: z.ZodType<T>,
  options: ChatOptions & { repairs?: number; label?: string } = {},
): Promise<ParseResult<T>> {
  const { repairs = 1, label = "chatJson", ...chatOptions } = options;
  const history = [...messages];

  for (let attempt = 0; ; attempt++) {
    const response = await provider.chat(history, { ...chatOptions, format: "json" });
    const parsed = parseWithSchema(response.content, schema);
    if (parsed.ok) {
      if (attempt > 0) console.info(`${label}: JSON valid after ${attempt} repair(s)`);
      return parsed;
    }
    console.warn(`${label}: ${parsed.error.slice(0, 200)}`);
    if (attempt >= repairs) return parsed;

    history.push(
      { role: "assistant", content: response.content },
      {
        role: "user",
        content: `Your previous reply was not valid. ${parsed.error}\nReply again with only the corrected JSON object, no other text.`,
      },
    );
  }
}
