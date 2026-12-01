import { describe, it, expect } from "vitest";
import { needsReasoning, stripThinking } from "../model/prompts/reasoning";

describe("stripThinking", () => {
  it("keeps only the answer", () => {
    expect(stripThinking("<thinking>6 + 25 = 31</thinking>\n<answer>About 31 months.</answer>")).toBe("About 31 months.");
  });
  it("drops thinking when there is no answer tag", () => {
    expect(stripThinking("<think>steps</think>\nAbout 31 months.")).toBe("About 31 months.");
  });
  it("drops an unclosed thinking block", () => {
    expect(stripThinking("Sure.<thinking>cut off mid")).toBe("Sure.");
  });
  it("handles an unclosed answer", () => {
    expect(stripThinking("<thinking>x</thinking><answer>Partial")).toBe("Partial");
  });
  it("leaves plain replies alone", () => {
    expect(stripThinking("I work at TCS.")).toBe("I work at TCS.");
  });
});

describe("needsReasoning", () => {
  it("flags multi-step questions", () => {
    expect(needsReasoning("How many months of experience do you have in total?")).toBe(true);
    expect(needsReasoning("What was the gap between your internship and TCS?")).toBe(true);
  });
  it("skips simple lookups and chat", () => {
    expect(needsReasoning("Where do you work?")).toBe(false);
    expect(needsReasoning("Hi there!")).toBe(false);
  });
});
