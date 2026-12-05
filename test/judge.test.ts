import { describe, it, expect } from "vitest";
import { judge, Verdict } from "../eval/judge";
import type { LLMProvider } from "../model/providers/provider";

const fake = (content: string): LLMProvider => ({ chat: async () => ({ content }) }) as unknown as LLMProvider;

describe("judge", () => {
  it("returns a validated verdict", async () => {
    const v = await judge(fake('{"reason":"matches gold","correct":true,"faithful":true}'), {
      question: "q", goldAnswer: "g", answer: "a", evidence: "e",
    });
    expect(v.ok && v.data).toEqual({ reason: "matches gold", correct: true, faithful: true });
  });
  it("rejects a verdict without a reason", () => {
    expect(Verdict.safeParse({ correct: true, faithful: true }).success).toBe(false);
  });
});
