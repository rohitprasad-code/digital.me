import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { extractJson, parseWithSchema, chatJson } from "../model/structured";
import { runAgentLoop, ToolCallSchema } from "../model/agents/json_agent";
import type { LLMProvider, ChatMessage, ChatOptions } from "../model/providers/provider";

vi.mock("../model/registry/unified", () => ({
  registry: {
    listTools: () => [{ name: "get_weather", description: "", parameters: {} }],
    getTool: (name: string) =>
      name === "get_weather" ? { execute: async () => ({ temp: 21 }) } : undefined,
  },
}));

/** Provider that replies with the scripted answers in order. */
function scripted(replies: string[]) {
  const calls: { messages: ChatMessage[]; options?: ChatOptions }[] = [];
  const provider: LLMProvider = {
    chat: async (messages, options) => {
      calls.push({ messages: [...messages], options });
      return { content: replies[Math.min(calls.length - 1, replies.length - 1)] };
    },
    chatStream: async function* () {},
    healthCheck: async () => {},
  };
  return { provider, calls };
}

const Person = z.object({ name: z.string(), year: z.number() });

describe("extractJson", () => {
  it("handles fences, prose and <think> blocks", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here you go: {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(extractJson('<think>{"no":0}</think>{"a":1}')).toEqual({ a: 1 });
  });
});

describe("parseWithSchema", () => {
  it("rejects valid JSON with the wrong shape, naming the field", () => {
    const res = parseWithSchema('{"name":"Rohit","year":"2024"}', Person);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("year");
  });

  it("rejects broken JSON without throwing", () => {
    const res = parseWithSchema('{"name": "Rohit",', Person);
    expect(res.ok).toBe(false);
  });
});

describe("chatJson repair loop", () => {
  it("sends the validation error back once and accepts the repaired JSON", async () => {
    const { provider, calls } = scripted(['{"name":"Rohit"}', '{"name":"Rohit","year":2024}']);
    const res = await chatJson(provider, [{ role: "user", content: "who?" }], Person);
    expect(res).toEqual({ ok: true, data: { name: "Rohit", year: 2024 } });
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1)!.content).toContain("year");
    expect(calls[0].options?.format).toBe("json");
  });

  it("gives up after one repair and returns the error", async () => {
    const { provider, calls } = scripted(["nope", "still nope"]);
    const res = await chatJson(provider, [{ role: "user", content: "who?" }], Person);
    expect(res.ok).toBe(false);
    expect(calls).toHaveLength(2);
  });
});

describe("JSON agent tool calls", () => {
  it("schema requires a tool name", () => {
    expect(ToolCallSchema.safeParse({ arguments: {} }).success).toBe(false);
    expect(ToolCallSchema.safeParse({ tool: "x" }).success).toBe(true);
  });

  it("repairs an invalid tool call once, then runs the tool", async () => {
    const { provider, calls } = scripted([
      '```json\n{"tool": 5}\n```',
      '```json\n{"tool": "get_weather", "arguments": {}}\n```',
      "It is 21 degrees.",
    ]);
    const answer = await runAgentLoop(provider, "sys", [{ role: "user", content: "weather?" }]);
    expect(answer).toBe("It is 21 degrees.");
    expect(calls).toHaveLength(3);
    expect(calls[1].messages.at(-1)!.content).toMatch(/schema|tool/i);
  });

  it("returns a safe fallback instead of raw JSON when the repair also fails", async () => {
    const { provider, calls } = scripted([
      '```json\n{"tool": 5}\n```',
      'Let me check.\n```json\n{"arguments": 1}\n```',
    ]);
    const answer = await runAgentLoop(provider, "sys", [{ role: "user", content: "weather?" }]);
    expect(answer).toBe("Let me check.");
    expect(answer).not.toContain("{");
    expect(calls).toHaveLength(2);
  });
});
