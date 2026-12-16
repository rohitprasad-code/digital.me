import type {
  LLMProvider,
  ChatMessage,
  ChatOptions,
  ChatResponse,
} from "../provider";
import { DEFAULT_TEMPERATURE } from "../provider";
import type { EmbeddingProvider } from "../embeddings";
import { getGroqClient, groqModelSelector, reasoningEffortFor } from "./model_selector";

// Groq's free tier limits tokens per day separately for each model. When the
// chosen model's daily limit is used up, GROQ_DAILY_FALLBACK_MODEL takes over
// for the rest of the process instead of every later call failing.
let dailyLimitHit = false;

export function isDailyLimitError(err: unknown): boolean {
  const e = err as { status?: number; message?: string };
  return e?.status === 429 && /tokens per day|\bTPD\b/i.test(e.message ?? "");
}

async function pickModel(requested?: string): Promise<string> {
  const fallback = process.env.GROQ_DAILY_FALLBACK_MODEL;
  if (dailyLimitHit && fallback && !requested) return fallback;
  return groqModelSelector.resolve(requested);
}

export async function withDailyFallback<T>(
  requested: string | undefined,
  call: (model: string) => Promise<T>,
): Promise<T> {
  const model = await pickModel(requested);
  try {
    return await call(model);
  } catch (err) {
    const fallback = process.env.GROQ_DAILY_FALLBACK_MODEL;
    if (!fallback || requested || model === fallback || !isDailyLimitError(err)) throw err;
    if (!dailyLimitHit) console.warn(`Groq daily token limit reached on ${model}; switching to ${fallback}`);
    dailyLimitHit = true;
    return call(fallback);
  }
}

export function resetGroqDailyLimit(): void {
  dailyLimitHit = false;
}

export class GroqProvider implements LLMProvider {
  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    return withDailyFallback(options?.model, (modelName) => this.chatOn(modelName, messages, options));
  }

  private async chatOn(
    modelName: string,
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    const groq = getGroqClient();

    const response = await groq.chat.completions.create({
      messages: messages as { role: "system" | "user" | "assistant"; content: string }[],
      model: modelName,
      stream: false,
      temperature: options?.temperature ?? DEFAULT_TEMPERATURE,
      // format: "json" used to be ignored here (only Ollama honoured it).
      ...(options?.format === "json"
        ? { response_format: { type: "json_object" as const } }
        : {}),
      ...reasoningEffortFor(modelName),
    }, { signal: options?.signal });

    let content = response.choices[0]?.message?.content || "";
    content = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    return { content, model: response.model, usage: { input: response.usage?.prompt_tokens, output: response.usage?.completion_tokens } };
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    const groq = getGroqClient();
    // The 429 arrives when the stream is created, before any text is
    // yielded, so switching models here never repeats output.
    const stream = await withDailyFallback(options?.model, (modelName) =>
      groq.chat.completions.create({
        messages: messages as { role: "system" | "user" | "assistant"; content: string }[],
        model: modelName,
        stream: true,
        temperature: options?.temperature ?? DEFAULT_TEMPERATURE,
        ...reasoningEffortFor(modelName),
      }),
    );

    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content;
      if (text) {
        yield text;
      }
    }
  }

  async healthCheck(): Promise<void> {
    await groqModelSelector.verify();
  }
}

const DEFAULT_EMBEDDING_MODEL = "nomic-embed-text-v1_5";

export class GroqEmbeddingProvider implements EmbeddingProvider {
  async embed(text: string): Promise<number[]> {
    const groq = getGroqClient();
    const modelName =
      process.env.GROQ_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;

    const response = await groq.embeddings.create({
      input: text,
      model: modelName,
    });

    return response.data[0].embedding as number[];
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const groq = getGroqClient();
    const modelName =
      process.env.GROQ_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;

    const response = await groq.embeddings.create({
      input: texts,
      model: modelName,
    });

    return response.data.map((d) => d.embedding as number[]);
  }
}
