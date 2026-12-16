import { describe, it, expect, vi } from "vitest";
import { verifyGrounding, parseVerdict } from "../model/middleware/grounding";

const mockChat = vi.fn();
const providerAsked = vi.fn();

vi.mock("../model/providers/provider", () => {
  return {
    isAbortError: (_e: unknown, signal?: AbortSignal) => !!signal?.aborted,
    getLLMProvider: (name?: string) => (providerAsked(name), {
      chat: mockChat,
      chatStream: async function* () {},
      healthCheck: async () => {},
    }),
  };
});

describe("Factual Grounding Guardrails", () => {
  it("should return safe = true if context is empty", async () => {
    const res = await verifyGrounding("", "I have 10 years of experience.");
    expect(res.safe).toBe(true);
  });

  it("should return safe = true when LLM responds with SAFE", async () => {
    mockChat.mockResolvedValueOnce({ content: "SAFE" });
    const res = await verifyGrounding(
      "I have 3 years of experience as a developer.",
      "I have 3 years of experience."
    );
    expect(res.safe).toBe(true);
    expect(mockChat).toHaveBeenCalled();
  });

  it("should return safe = false and feedback when LLM responds with UNSAFE", async () => {
    mockChat.mockResolvedValueOnce({
      content: "UNSAFE: The response claims 10 years of experience but the context only states 3 years."
    });
    const res = await verifyGrounding(
      "I have 3 years of experience as a developer.",
      "I have 10 years of experience."
    );
    expect(res.safe).toBe(false);
    expect(res.feedback).toContain("The response claims 10 years of experience");
  });

  it("passes the user's question to the checker", async () => {
    mockChat.mockResolvedValueOnce({ content: "SAFE" });
    await verifyGrounding("Works in Pune.", "Pune, not Bangalore.", undefined, "Do you work in Bangalore?");
    const prompt = mockChat.mock.calls.at(-1)![0][0].content as string;
    expect(prompt).toContain("User's Question:\nDo you work in Bangalore?");
  });
});

describe("parseVerdict", () => {
  it.each([
    ["SAFE", true],
    ["Everything appears grounded.\nSAFE", true],
    ["**SAFE**", true],
    ["<think>Bangalore? It is denied.</think>\nSAFE", true],
    ["SAFE.", true],
    ["UNSAFE: claims 10 years", false],
    ["Checking claims...\nUNSAFE: claims Infosys", false],
    ["**UNSAFE:** claims Infosys", false],
    ["I am not sure.", false],
  ])("%j -> safe=%s", (raw, safe) => {
    expect(parseVerdict(raw).safe).toBe(safe);
  });

  it("keeps the feedback text of an UNSAFE verdict", () => {
    expect(parseVerdict("Reasoning.\nUNSAFE: claims Infosys").feedback).toBe("claims Infosys");
  });
});

describe("GROUNDING_PROVIDER", () => {
  it("runs the check on the configured provider instead of the answering one", async () => {
    process.env.GROUNDING_PROVIDER = "gemini";
    mockChat.mockResolvedValueOnce({ content: "SAFE" });
    await verifyGrounding("I live in Ranchi.", "I live in Ranchi.", "groq");
    expect(providerAsked).toHaveBeenLastCalledWith("gemini");
    delete process.env.GROUNDING_PROVIDER;
    mockChat.mockResolvedValueOnce({ content: "SAFE" });
    await verifyGrounding("I live in Ranchi.", "I live in Ranchi.", "groq");
    expect(providerAsked).toHaveBeenLastCalledWith("groq");
  });
});

describe("grounding time limit", () => {
  // A checker stuck on rate-limit retries: it only ends when its signal aborts.
  const hangUntilAborted = (_m: unknown, opts: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });

  it("lets the answer through, marked unchecked, when the check runs too long", async () => {
    process.env.GROUNDING_TIMEOUT_MS = "50";
    mockChat.mockImplementationOnce(hangUntilAborted);
    const started = Date.now();
    const res = await verifyGrounding("I work at TCS.", "I work at TCS.");
    delete process.env.GROUNDING_TIMEOUT_MS;
    expect(res).toMatchObject({ safe: true, unchecked: true });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("still cancels when the client disconnects", async () => {
    process.env.GROUNDING_TIMEOUT_MS = "5000";
    mockChat.mockImplementationOnce(hangUntilAborted);
    const client = new AbortController();
    const pending = verifyGrounding("I work at TCS.", "I work at TCS.", undefined, "Where?", client.signal);
    client.abort();
    await expect(pending).rejects.toThrow();
    delete process.env.GROUNDING_TIMEOUT_MS;
  });
});
