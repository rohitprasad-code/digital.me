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

export const ollama = new Ollama({
  host: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
});

const DEFAULT_CHAT_MODEL = "llama3";
const DEFAULT_EMBEDDING_MODEL = "nomic-embed-text";

// Ollama's default context is ~2k tokens. Anything longer is silently cut from the
// middle (it keeps only the first few tokens and the most recent ones), which drops
// most of our ~1.6k-token system prompt and the retrieved context. llama3 was trained
// on 8192, so use that unless overridden.
const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX) || 8192;
const ANSWER_RESERVE = 512; // room left for the reply

const enc = getEncoding("cl100k_base");

/** Warns when a prompt won't fit, instead of letting Ollama truncate it silently. */
function checkFits(messages: ChatMessage[]) {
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
      model: options?.model || DEFAULT_CHAT_MODEL,
      messages,
      stream: false,
      options: { num_ctx: NUM_CTX, temperature: options?.temperature ?? DEFAULT_TEMPERATURE },
      ...(options?.format ? { format: options.format } : {}),
    });

    return { content: response.message.content };
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    checkFits(messages);
    const response = await ollama.chat({
      model: options?.model || DEFAULT_CHAT_MODEL,
      messages,
      stream: true,
      options: { num_ctx: NUM_CTX, temperature: options?.temperature ?? DEFAULT_TEMPERATURE },
    });

    for await (const part of response) {
      yield part.message.content;
    }
  }

  async healthCheck(): Promise<void> {
    await ollama.list();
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
    const limit = 5;
    const results: number[][] = [];
    for (let i = 0; i < texts.length; i += limit) {
      const chunk = texts.slice(i, i + limit);
      const chunkResults = await Promise.all(
        chunk.map(async (text) => {
          const response = await ollama.embeddings({
            model: DEFAULT_EMBEDDING_MODEL,
            prompt: text,
          });
          return response.embedding;
        })
      );
      results.push(...chunkResults);
    }
    return results;
  }
}
