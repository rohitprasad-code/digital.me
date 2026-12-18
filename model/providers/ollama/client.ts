import { Ollama } from "ollama";
import type {
  LLMProvider,
  ChatMessage,
  ChatOptions,
  ChatResponse,
} from "../provider";
import { DEFAULT_TEMPERATURE } from "../provider";
import type { EmbeddingProvider } from "../embeddings";
import { getEncoding } from "js-tiktoken";
import { log } from "../../../utils/logger";
import { createModelSelector } from "../model_selector";

export const ollama = new Ollama({
  host: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
});

export const ollamaModelSelector = createModelSelector({
  provider: "ollama",
  envVars: ["OLLAMA_CHAT_MODEL"],
  fallback: "llama3",
  preferred: [/llama3\.3/i, /qwen3/i, /llama3\.1/i, /llama3/i, /mistral/i, /gemma/i],
  async listModels() {
    const { models } = await ollama.list();
    return models.map((m) => ({
      id: m.name,
      aliases: m.name.endsWith(":latest") ? [m.name.slice(0, -":latest".length)] : [],
      eligible: !/embed/i.test(m.name),
      createdAt: new Date(m.modified_at).getTime(),
    }));
  },
});
const DEFAULT_EMBEDDING_MODEL = process.env.OLLAMA_EMBEDDING_MODEL || "nomic-embed-text";

// Ollama's default context is ~2k tokens. Anything longer is silently cut from the
// middle (it keeps only the first few tokens and the most recent ones), which drops
// most of our ~1.6k-token system prompt and the retrieved context. llama3 was trained
// on 8192, so use that unless overridden.
// OLLAMA_NUM_CTX=model sends neither num_ctx nor a default temperature, so a
// model built from a Modelfile (model/providers/ollama/Modelfile.twin) keeps
// its own settings; Ollama's built-in defaults apply to a plain model then.
const USE_MODEL_SETTINGS = process.env.OLLAMA_NUM_CTX === "model";
const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX) || 8192;

/** Per-request options: the app's defaults, or only what the caller asked for. */
export function requestOptions(temperature?: number, useModel = USE_MODEL_SETTINGS): Record<string, number> {
  if (useModel) return temperature === undefined ? {} : { temperature };
  return { num_ctx: NUM_CTX, temperature: temperature ?? DEFAULT_TEMPERATURE };
}
const ANSWER_RESERVE = 512; // room left for the reply

const enc = getEncoding("cl100k_base");

/** Warns when a prompt won't fit, instead of letting Ollama truncate it silently. */
function checkFits(messages: ChatMessage[]) {
  if (USE_MODEL_SETTINGS) return;
  const promptTokens = messages.reduce((n, m) => n + enc.encode(m.content).length + 4, 0);
  if (promptTokens > NUM_CTX - ANSWER_RESERVE) {
    log.warn(
      `Ollama prompt is ~${promptTokens} tokens but num_ctx is ${NUM_CTX}; ` +
        "the middle of the prompt will be dropped. Retrieve fewer chunks or raise OLLAMA_NUM_CTX.",
    );
  }
}

export class OllamaProvider implements LLMProvider {
  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    checkFits(messages);
    // The shared client's abort() would cancel every in-flight request, so a
    // cancellable call gets its own client whose fetch carries the signal.
    const client = options?.signal
      ? new Ollama({
          host: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
          fetch: (input, init) => fetch(input, { ...init, signal: options.signal }),
        })
      : ollama;
    const response = await client.chat({
      model: await ollamaModelSelector.resolve(options?.model),
      messages,
      stream: false,
      think: false,
      options: requestOptions(options?.temperature),
      ...(options?.format ? { format: options.format } : {}),
    });

    return { content: response.message.content, model: response.model, usage: { input: response.prompt_eval_count, output: response.eval_count } };
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    checkFits(messages);
    const response = await ollama.chat({
      model: await ollamaModelSelector.resolve(options?.model),
      messages,
      stream: true,
      think: false,
      options: requestOptions(options?.temperature),
    });

    for await (const part of response) {
      yield part.message.content;
    }
  }

  async healthCheck(): Promise<void> {
    await ollamaModelSelector.verify();
  }
}

export class OllamaEmbeddingProvider implements EmbeddingProvider {
  async embed(text: string): Promise<number[]> {
    const response = await ollama.embeddings({
      model: DEFAULT_EMBEDDING_MODEL,
      prompt: text,
    });
    return response.embedding;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    // /api/embed takes a list, so the whole batch is one request.
    const response = await ollama.embed({ model: DEFAULT_EMBEDDING_MODEL, input: texts });
    return response.embeddings;
  }
}
