import { GoogleGenerativeAI } from "@google/generative-ai";
import type {
  LLMProvider,
  ChatMessage,
  ChatOptions,
  ChatResponse,
} from "../provider";
import { DEFAULT_TEMPERATURE } from "../provider";
import type { EmbeddingProvider } from "../embeddings";
import { resolveGeminiModel, geminiModelSelector } from "./model_selector";

function getGenAI(): GoogleGenerativeAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not set. Get one from https://aistudio.google.com/apikey",
    );
  }
  return new GoogleGenerativeAI(apiKey);
}

const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";

/**
 * Convert our unified ChatMessage[] into Gemini's format.
 * Gemini uses { role: 'user' | 'model', parts: [{ text }] } and a separate systemInstruction.
 */
function toGeminiMessages(messages: ChatMessage[]) {
  const systemMessages = messages.filter((m) => m.role === "system");
  const chatMessages = messages.filter((m) => m.role !== "system");

  const systemInstruction =
    systemMessages.length > 0
      ? systemMessages.map((m) => m.content).join("\n")
      : undefined;

  const history = chatMessages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  // Gemini startChat history must start with a 'user' message. If the first message is from 'model', drop it.
  while (history.length > 0 && history[0].role === "model") {
    history.shift();
  }

  return { systemInstruction, history };
}

export class GeminiProvider implements LLMProvider {
  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    const genAI = getGenAI();
    const modelName =
      await resolveGeminiModel(options?.model);
    const { systemInstruction, history } = toGeminiMessages(messages);

    const model = genAI.getGenerativeModel({
      model: modelName,
      ...(systemInstruction ? { systemInstruction } : {}),
      generationConfig: {
        temperature: options?.temperature ?? DEFAULT_TEMPERATURE,
        // format: "json" used to be ignored here (only Ollama honoured it).
        ...(options?.format === "json" ? { responseMimeType: "application/json" } : {}),
      },
    });

    // Pull the last user message as the prompt; everything else is history
    const lastMessage = history.pop();
    if (!lastMessage) throw new Error("No messages provided");

    const chat = model.startChat({ history });
    const result = await chat.sendMessage(lastMessage.parts[0].text, {
      signal: options?.signal,
    });
    const text = result.response.text();

    const meta = result.response.usageMetadata;
    return { content: text, model: modelName, usage: { input: meta?.promptTokenCount, output: meta?.candidatesTokenCount } };
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    const genAI = getGenAI();
    const modelName =
      await resolveGeminiModel(options?.model);
    const { systemInstruction, history } = toGeminiMessages(messages);

    const model = genAI.getGenerativeModel({
      model: modelName,
      ...(systemInstruction ? { systemInstruction } : {}),
      generationConfig: { temperature: options?.temperature ?? DEFAULT_TEMPERATURE },
    });

    const lastMessage = history.pop();
    if (!lastMessage) throw new Error("No messages provided");

    const chat = model.startChat({ history });
    const result = await chat.sendMessageStream(lastMessage.parts[0].text);

    for await (const chunk of result.stream) {
      const text = chunk.text();
      if (text) yield text;
    }
  }

  async healthCheck(): Promise<void> {
    if (!process.env.GEMINI_API_KEY) getGenAI(); // throws the setup hint
    await geminiModelSelector.verify();
  }
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
  async embed(text: string): Promise<number[]> {
    const genAI = getGenAI();
    const modelName = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
    const model = genAI.getGenerativeModel({ model: modelName });

    const result = await model.embedContent({
      content: { role: "user", parts: [{ text }] },
      outputDimensionality: 768,
    } as unknown as Parameters<typeof model.embedContent>[0]);
    return result.embedding.values;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const genAI = getGenAI();
    const modelName = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
    const model = genAI.getGenerativeModel({ model: modelName });

    const result = await model.batchEmbedContents({
      requests: texts.map((text) => ({
        model: modelName,
        content: { role: "user", parts: [{ text }] },
        outputDimensionality: 768,
      })),
    } as unknown as Parameters<typeof model.batchEmbedContents>[0]);

    return result.embeddings.map((e) => e.values);
  }
}
