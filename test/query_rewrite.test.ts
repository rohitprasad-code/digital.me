import { describe, it, expect, vi, afterEach } from "vitest";

const chat = vi.fn();
vi.mock("../model/providers/provider", () => ({ getLLMProvider: () => ({ chat }) }));

import { hasHistory, rewritePrompt, rewriteStandalone, type Turn } from "../memory/retrieval/rewrite";

const followUp: Turn[] = [
  { role: "user", content: "Where do you work right now?" },
  { role: "assistant", content: "At TCS in Pune." },
  { role: "user", content: "And before that?" },
];

describe("standalone query rewrite", () => {
  afterEach(() => {
    chat.mockReset();
    delete process.env.QUERY_REWRITE;
  });

  it("skips a first message: nothing to refer back to", async () => {
    expect(hasHistory([{ role: "user", content: "hi" }])).toBe(false);
    expect(await rewriteStandalone([{ role: "user", content: "hi" }])).toBe("hi");
    expect(chat).not.toHaveBeenCalled();
  });

  it("puts earlier turns and the last message in the prompt", () => {
    const [, user] = rewritePrompt(followUp);
    expect(user.content).toContain("assistant: At TCS in Pune.");
    expect(user.content).toContain("Last user message: And before that?");
  });

  it("returns the model's first line at temperature 0", async () => {
    chat.mockResolvedValue({ content: '"What did you do before working at TCS?"\nextra' });
    expect(await rewriteStandalone(followUp)).toBe("What did you do before working at TCS?");
    expect(chat.mock.calls[0][1].temperature).toBe(0);
  });

  it("falls back to the original question on error or when off", async () => {
    chat.mockRejectedValue(new Error("down"));
    expect(await rewriteStandalone(followUp)).toBe("And before that?");
    process.env.QUERY_REWRITE = "off";
    expect(await rewriteStandalone(followUp)).toBe("And before that?");
  });
});
