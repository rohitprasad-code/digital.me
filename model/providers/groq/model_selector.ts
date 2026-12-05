import Groq from "groq-sdk";
import { createModelSelector } from "../model_selector";

let _client: { key: string; groq: Groq } | null = null;

export function getGroqClient(): Groq {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not set. Get one from https://console.groq.com/keys");
  }
  if (_client?.key !== apiKey) {
    // maxRetries: 0 — the SDK's own retries sleep silently for the server's
    // retry-after (31 s observed). utils/retry.ts retries visibly instead.
    _client = { key: apiKey, groq: new Groq({ apiKey, maxRetries: 0 }) };
  }
  return _client.groq;
}

interface GroqModel {
  id: string;
  active?: boolean;
  supported_features?: string[];
  context_window?: number;
  context_length?: number;
}

const PREFERRED_MODEL_PATTERNS = [
  /llama-3\.3-70b/i,
  /llama-3\.1-70b/i,
  /qwen-3\.6-27b/i,
  /qwen-3.*-27b/i,
  /qwen.*-72b/i,
  /qwen.*-27b/i,
  /llama-3\.1-8b/i,
  /llama3-70b/i,
  /llama3-8b/i,
];

export const groqModelSelector = createModelSelector({
  provider: "groq",
  envVars: ["GROQ_CHAT_MODEL"],
  fallback: "qwen/qwen3.6-27b",
  preferred: PREFERRED_MODEL_PATTERNS,
  async listModels() {
    const { data } = await getGroqClient().models.list();
    return (data as unknown as GroqModel[])
      .filter((m) => m.active !== false)
      .map((m) => ({
        id: m.id,
        eligible: (m.supported_features ?? []).includes("tools"),
        contextWindow: m.context_window || m.context_length || 0,
      }));
  },
});

/**
 * Qwen models accept reasoning_effort "none" (no hidden reasoning tokens);
 * gpt-oss models reject it and take "low" as their lowest setting.
 */
export function reasoningEffortFor(model: string): Record<string, unknown> {
  return { reasoning_effort: /gpt-oss/i.test(model) ? "low" : "none" };
}
