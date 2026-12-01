import type {
  LLMProvider,
  ChatMessage,
  ChatOptions,
  ChatResponse,
} from "../provider";
import { DEFAULT_TEMPERATURE } from "../provider";
import type { EmbeddingProvider } from "../embeddings";
import { getGroqClient, groqModelSelector } from "./model_selector";

export class GroqProvider implements LLMProvider {
  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    const groq = getGroqClient();
    const modelName =
      await groqModelSelector.resolve(options?.model);

    const response = await groq.chat.completions.create({
      messages: messages as { role: "system" | "user" | "assistant"; content: string }[],
      model: modelName,
      stream: false,
      temperature: options?.temperature ?? DEFAULT_TEMPERATURE,
      // format: "json" used to be ignored here (only Ollama honoured it).
      ...(options?.format === "json"
        ? { response_format: { type: "json_object" as const } }
        : {}),
      ...({ reasoning_effort: "none" } as Record<string, unknown>),
    }, { signal: options?.signal });

    let content = response.choices[0]?.message?.content || "";
    content = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    return { content, model: response.model };
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    const groq = getGroqClient();
    const modelName =
      await groqModelSelector.resolve(options?.model);

    const stream = await groq.chat.completions.create({
      messages: messages as { role: "system" | "user" | "assistant"; content: string }[],
      model: modelName,
      stream: true,
      temperature: options?.temperature ?? DEFAULT_TEMPERATURE,
      ...({ reasoning_effort: "none" } as Record<string, unknown>),
    });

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
