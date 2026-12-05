import { describe, it, expect } from "vitest";
import { assess, contextPrecision, failureSource } from "../eval/rag_metrics";
import type { LLMProvider } from "../model/providers/provider";

const fake = (content: string): LLMProvider => ({ chat: async () => ({ content }) }) as unknown as LLMProvider;

describe("contextPrecision", () => {
  it("is 1 when the relevant chunks come first", () => {
    expect(contextPrecision([1, 2], 10)).toBe(1);
  });
  it("rewards relevant chunks that rank higher", () => {
    // one relevant chunk at rank 2 → precision@2 = 0.5
    expect(contextPrecision([2], 10)).toBe(0.5);
    // ranks 1 and 3 → (1/1 + 2/3) / 2
    expect(contextPrecision([1, 3], 10)).toBeCloseTo(0.8333, 3);
  });
  it("is 0 with no relevant chunks and ignores out-of-range numbers", () => {
    expect(contextPrecision([], 10)).toBe(0);
    expect(contextPrecision([0, 11], 10)).toBe(0);
  });
});

describe("failureSource", () => {
  it("blames generation only when the context had everything", () => {
    expect(failureSource(true, "none")).toBe("ok");
    expect(failureSource(false, "full")).toBe("generation");
    expect(failureSource(false, "partial")).toBe("retrieval");
    expect(failureSource(false, "none")).toBe("retrieval");
  });
});

describe("assess", () => {
  it("returns a validated verdict", async () => {
    const v = await assess(fake('{"reason":"r","relevant_chunks":[1],"context_recall":"full","answer_relevant":true}'), {
      question: "q", goldAnswer: "g", answer: "a", chunks: ["c"],
    });
    expect(v.ok && v.data.context_recall).toBe("full");
  });
  it("rejects an unknown recall label", async () => {
    const v = await assess(fake('{"reason":"r","relevant_chunks":[],"context_recall":"most","answer_relevant":true}'), {
      question: "q", goldAnswer: "g", answer: "a", chunks: [],
    });
    expect(v.ok).toBe(false);
  });
});
