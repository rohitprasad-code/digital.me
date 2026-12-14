import { describe, it, expect, vi, beforeEach } from "vitest";

const create = vi.fn();
vi.mock("../model/providers/groq/model_selector", () => ({
  getGroqClient: () => ({ chat: { completions: { create } } }),
  groqModelSelector: { resolve: async (m?: string) => m ?? "openai/gpt-oss-120b" },
  reasoningEffortFor: () => ({}),
}));

import { GroqProvider, resetGroqDailyLimit, isDailyLimitError } from "../model/providers/groq/client";

const tpd = Object.assign(new Error("429 Rate limit reached ... on tokens per day (TPD): Limit 200000"), { status: 429 });
const ok = (model: string) => ({ model, choices: [{ message: { content: "hi" } }] });

describe("Groq daily-limit fallback", () => {
  beforeEach(() => {
    create.mockReset();
    resetGroqDailyLimit();
    process.env.GROQ_DAILY_FALLBACK_MODEL = "llama-3.3-70b-versatile";
  });

  it("detects only daily-limit 429s", () => {
    expect(isDailyLimitError(tpd)).toBe(true);
    expect(isDailyLimitError(Object.assign(new Error("tokens per minute (TPM)"), { status: 429 }))).toBe(false);
  });

  it("switches to the fallback model and stays on it", async () => {
    create.mockRejectedValueOnce(tpd).mockImplementation(async (b: { model: string }) => ok(b.model));
    const p = new GroqProvider();
    expect((await p.chat([{ role: "user", content: "x" }])).model).toBe("llama-3.3-70b-versatile");
    expect((await p.chat([{ role: "user", content: "x" }])).model).toBe("llama-3.3-70b-versatile");
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("rethrows without a fallback model set", async () => {
    delete process.env.GROQ_DAILY_FALLBACK_MODEL;
    create.mockRejectedValueOnce(tpd);
    await expect(new GroqProvider().chat([{ role: "user", content: "x" }])).rejects.toBe(tpd);
  });
});
