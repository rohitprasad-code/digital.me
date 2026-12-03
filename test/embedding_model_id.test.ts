import { describe, it, expect, afterEach, vi } from "vitest";
import { embeddingModelId } from "../model/providers/embeddings";

afterEach(() => vi.unstubAllEnvs());

describe("embeddingModelId", () => {
  it("names the embedding provider and model, not the chat provider", () => {
    vi.stubEnv("LLM_PROVIDER", "groq");
    vi.stubEnv("EMBEDDING_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_EMBEDDING_MODEL", "");
    expect(embeddingModelId()).toBe("gemini:gemini-embedding-001");
  });
  it("uses the configured model name", () => {
    vi.stubEnv("EMBEDDING_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_EMBEDDING_MODEL", "nomic-embed-text");
    expect(embeddingModelId()).toBe("ollama:nomic-embed-text");
  });
});
