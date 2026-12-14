import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { runAgentLoop } from "../model/agents/groq_agent";
import { callKey, withTimeout, Budget, errorResult, loopLimits } from "../model/agents/loop_guards";

vi.mock("../model/registry/tools", () => {
  const TOOL_MAP: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {};
  return { TOOL_MAP, toolSchemas: [], initializeMcpTools: vi.fn(), isInitialized: true };
});

const mockCreate = vi.fn();
vi.mock("groq-sdk", () => ({
  default: class MockGroq {
    chat = { completions: { create: mockCreate } };
    models = { list: vi.fn().mockResolvedValue({ data: [] }) };
  },
}));

function toolCallReply(name: string, args: object, id = "c") {
  return {
    model: "fake",
    choices: [{ message: { role: "assistant", content: "", tool_calls: [
      { id, type: "function", function: { name, arguments: JSON.stringify(args) } },
    ] } }],
  };
}
const textReply = (content: string) => ({ model: "fake", choices: [{ message: { role: "assistant", content } }] });

/** A model that never stops asking for tools; the summary call (no `tools`) gets text. */
function loopForever(argsFor: (n: number) => object) {
  let n = 0;
  mockCreate.mockImplementation(async (req: { tools?: unknown }) =>
    req.tools ? toolCallReply("echo", argsFor(n++), `c${n}`) : textReply("summary"),
  );
}

describe("loop guard helpers", () => {
  it("callKey ignores key order", () => {
    expect(callKey("t", { a: 1, b: { y: 2, x: 1 } })).toBe(callKey("t", { b: { x: 1, y: 2 }, a: 1 }));
    expect(callKey("t", { a: 1 })).not.toBe(callKey("t", { a: 2 }));
  });

  it("withTimeout rejects slow work and passes fast work", async () => {
    await expect(withTimeout(new Promise(() => {}), 20)).rejects.toThrow("timed out after 20ms");
    await expect(withTimeout(Promise.resolve(7), 20)).resolves.toBe(7);
  });

  it("Budget counts down with the clock", () => {
    let t = 0;
    const b = new Budget(100, () => t);
    t = 40;
    expect(b.remaining()).toBe(60);
    t = 150;
    expect(b.spent()).toBe(true);
  });

  it("errorResult wraps anything thrown", () => {
    expect(errorResult(new Error("boom"))).toEqual({ error: "boom" });
    expect(errorResult("bad")).toEqual({ error: "bad" });
  });
});

describe("agent loop guards", () => {
  let echoCalls = 0;

  beforeEach(async () => {
    mockCreate.mockReset();
    process.env.GROQ_API_KEY = "mock-key";
    process.env.GROQ_CHAT_MODEL = "fake";
    echoCalls = 0;
    const { TOOL_MAP } = await import("../model/registry/tools");
    TOOL_MAP.echo = async (args) => {
      echoCalls++;
      return args;
    };
    TOOL_MAP.explode = async () => {
      throw new Error("disk on fire");
    };
  });

  afterEach(() => {
    delete process.env.AGENT_MAX_STEPS;
    delete process.env.AGENT_BUDGET_MS;
  });

  it("stops a model that loops forever after the step limit", async () => {
    loopForever((n) => ({ n }));
    const answer = await runAgentLoop("sys", [{ role: "user", content: "hi" }]);
    expect(answer).toBe("summary");
    expect(echoCalls).toBe(loopLimits().maxSteps);
    // maxSteps tool rounds plus one summary call
    expect(mockCreate).toHaveBeenCalledTimes(loopLimits().maxSteps + 1);
  });

  it("stops when the same tool is called again with the same arguments", async () => {
    loopForever(() => ({ q: "same" }));
    const answer = await runAgentLoop("sys", [{ role: "user", content: "hi" }]);
    expect(answer).toBe("summary");
    expect(echoCalls).toBe(1);
    expect(mockCreate).toHaveBeenCalledTimes(3); // call, repeat, summary
    const summaryMsgs = mockCreate.mock.calls[2][0].messages;
    expect(JSON.stringify(summaryMsgs)).toContain("Repeated call");
  });

  it("returns a thrown error to the model as a tool result", async () => {
    mockCreate
      .mockResolvedValueOnce(toolCallReply("explode", {}))
      .mockImplementationOnce(async (req: { messages: { role: string; content: string }[] }) => {
        const toolMsg = req.messages.find((m) => m.role === "tool");
        return textReply(`saw ${toolMsg?.content}`);
      });
    const outputs: string[] = [];
    const answer = await runAgentLoop("sys", [{ role: "user", content: "hi" }], outputs);
    expect(answer).toBe('saw {"error":"disk on fire"}');
  });

  it("stops when the total budget is spent", async () => {
    process.env.AGENT_BUDGET_MS = "50";
    const { TOOL_MAP } = await import("../model/registry/tools");
    TOOL_MAP.echo = (args) => new Promise((r) => setTimeout(() => r(args), 30));
    loopForever((n) => ({ n }));
    const answer = await runAgentLoop("sys", [{ role: "user", content: "hi" }]);
    expect(answer).toBe("summary");
    // 30 ms per round against 50 ms: two rounds at most, not five
    expect(mockCreate.mock.calls.filter((c) => c[0].tools).length).toBeLessThanOrEqual(2);
  });
});
