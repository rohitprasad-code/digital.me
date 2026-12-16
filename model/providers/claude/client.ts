import Anthropic from "@anthropic-ai/sdk";
import type {
  LLMProvider,
  ChatMessage,
  ChatOptions,
  ChatResponse,
} from "../provider";

import { createModelSelector } from "../model_selector";

// Claude has no embeddings API, so embeddings stay on the other providers.
export const claudeModelSelector = createModelSelector({
  provider: "claude",
  envVars: ["CLAUDE_CHAT_MODEL"],
  fallback: "claude-opus-5-5",
  preferred: [/^claude-opus-/],
  async listModels() {
    const models = [];
    for await (const m of getClaudeClient().models.list()) {
      models.push({ id: m.id, createdAt: Date.parse(m.created_at) });
    }
    return models;
  },
});
type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const EFFORT = (process.env.CLAUDE_EFFORT || "medium") as Effort;
const MAX_TOKENS = 16000;
// Server-side fallback: if Claude declines a request on policy grounds, the
// API re-runs it on a suitable model inside the same call.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function getClaudeClient(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Get one from https://platform.claude.com/settings/keys",
    );
  }
  // maxRetries: 0 — utils/retry.ts handles retries visibly, like the Groq client.
  return new Anthropic({ maxRetries: 0 });
}

/**
 * The shared ChatMessage list may hold several system messages; Claude takes
 * one top-level system prompt and a user/assistant history starting with user.
 */
function toClaudeRequest(
  model: string,
  messages: ChatMessage[],
  options?: ChatOptions,
) {
  const systemParts = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content);
  // Other providers honour format: "json" natively; here it's an instruction.
  if (options?.format === "json") {
    systemParts.push(
      "Respond with only a single valid JSON object. No prose, no code fences.",
    );
  }
  const history: Anthropic.Beta.BetaMessageParam[] = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
  while (history.length && history[0].role !== "user") history.shift();

  return {
    model,
    max_tokens: MAX_TOKENS,
    // Thinking is always on for this model; effort sets how much. No
    // temperature: current Claude models reject sampling parameters.
    output_config: { effort: EFFORT },
    ...(systemParts.length ? { system: systemParts.join("\n\n") } : {}),
    messages: history,
    ...(/^claude-(opus|sonnet|fable|mythos)-/.test(model)
      ? { betas: [FALLBACK_BETA], fallbacks: "default" as const }
      : {}),
  };
}

function textOf(message: Anthropic.Beta.BetaMessage): string {
  if (message.stop_reason === "refusal") {
    throw new Error(
      `Claude declined the request (${message.stop_details?.category ?? "refusal"})`,
    );
  }
  return message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

export class ClaudeProvider implements LLMProvider {
  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    const client = getClaudeClient();
    const response = await client.beta.messages.create(
      toClaudeRequest(await claudeModelSelector.resolve(options?.model), messages, options),
      { signal: options?.signal },
    );
    return { content: textOf(response), model: response.model, usage: { input: response.usage?.input_tokens, output: response.usage?.output_tokens } };
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    const client = getClaudeClient();
    const stream = client.beta.messages.stream(
      toClaudeRequest(await claudeModelSelector.resolve(options?.model), messages, options),
      { signal: options?.signal },
    );
    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        yield event.delta.text;
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") textOf(final); // throws
  }

  async healthCheck(): Promise<void> {
    await claudeModelSelector.verify();
  }
}
