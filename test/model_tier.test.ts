import { describe, expect, it } from "vitest";
import { chooseTier, routingMode, tierModel } from "../model/providers/model_tier";

const easy = { category: "static", multiStep: false, agent: false, turns: 1 };

describe("model tiers", () => {
  it("sends simple static questions to the small model", () => {
    expect(chooseTier(easy, "auto")).toEqual({ tier: "small", reason: "simple" });
  });

  it("sends tools, multi-step, live data and long chats to the large model", () => {
    expect(chooseTier({ ...easy, agent: true }, "auto").reason).toBe("tools");
    expect(chooseTier({ ...easy, multiStep: true }, "auto").reason).toBe("multi-step");
    expect(chooseTier({ ...easy, category: "dynamic" }, "auto").reason).toBe("live data");
    expect(chooseTier({ ...easy, turns: 9 }, "auto").reason).toBe("long conversation");
  });

  it("can pin every answer to one tier", () => {
    expect(chooseTier({ ...easy, agent: true }, "small").tier).toBe("small");
    expect(chooseTier(easy, "large").tier).toBe("large");
  });

  it("reads settings", () => {
    expect(routingMode({})).toBe("off");
    expect(routingMode({ MODEL_ROUTING: "AUTO" })).toBe("auto");
    expect(routingMode({ MODEL_ROUTING: "weird" })).toBe("off");
    expect(tierModel("small", {})).toBe("openai/gpt-oss-20b");
    expect(tierModel("large", { GROQ_LARGE_MODEL: "x" })).toBe("x");
  });
});
