import { describe, it, expect } from "vitest";
import { bucketOf, parseRollout, pickVariant } from "../model/prompts/variants";
import { buildPrompt, promptVersion, PROMPT_VERSION } from "../model/prompts/chat_prompt";
import { armOf, compareArms, wilson, type QualityEvent } from "../memory/quality";

describe("prompt rollout", () => {
  it("parses name and share, and ignores anything unknown", () => {
    expect(parseRollout("direct:10")).toEqual({ name: "direct", percent: 10 });
    expect(parseRollout("direct")).toEqual({ name: "direct", percent: 100 });
    for (const v of [undefined, "", "off", "nope:10", "constructor:50", "direct:0", "direct:x"]) expect(parseRollout(v)).toBeNull();
  });
  it("keeps a visitor in one group and gives about the asked share", () => {
    const ips = Array.from({ length: 5000 }, (_, i) => `10.0.${i >> 8}.${i & 255}`);
    const hit = ips.filter((ip) => pickVariant(ip, "direct:10")).length / ips.length;
    expect(hit).toBeGreaterThan(0.08);
    expect(hit).toBeLessThan(0.12);
    expect(bucketOf("1.2.3.4", "direct")).toBe(bucketOf("1.2.3.4", "direct"));
  });
});

describe("prompt version", () => {
  const conversation = [{ role: "user" as const, content: "Hi" }];
  it("names the variant and changes with the prompt's text", () => {
    const main = buildPrompt({ mode: "default", chunks: [], conversation });
    const direct = buildPrompt({ mode: "default", chunks: [], conversation, variant: "direct" });
    expect(main.version).toMatch(new RegExp(`^${PROMPT_VERSION}#[0-9a-f]{8}$`));
    expect(direct.version).toMatch(new RegExp(`^${PROMPT_VERSION}\\+direct#[0-9a-f]{8}$`));
    // Added at the end: the start stays identical, so provider prompt caches still apply.
    expect(direct.system.startsWith(main.system)).toBe(true);
    expect(promptVersion("default", "direct")).toBe(direct.version);
  });
});

describe("compareArms", () => {
  const answer = (traceId: string, prompt?: string) =>
    ({ type: "answer", ts: 1, traceId, latencyMs: 1000, idk: false, inputTokens: 10, outputTokens: 5, ...(prompt && { versions: { prompt } }) }) as unknown as QualityEvent;
  const vote = (traceId: string, rating: "up" | "down") => ({ type: "feedback", ts: 2, traceId, rating }) as QualityEvent;
  it("groups by version and variant, whatever the mode's hash", () => {
    expect(armOf("core@v8+direct#0011aabb")).toBe("core@v8+direct");
    const arms = compareArms([
      answer("a", "core@v8#11111111"), answer("b", "core@v8#22222222"), answer("c", "core@v8+direct#33333333"), answer("d"),
      vote("a", "up"), vote("b", "down"), vote("c", "up"),
    ]);
    expect(arms.map((a) => [a.prompt, a.answers, a.votes, a.upRate])).toEqual([
      ["core@v8", 2, 2, 0.5],
      ["core@v8+direct", 1, 1, 1],
      ["(not recorded)", 1, 0, null],
    ]);
  });
  it("gives a wide range for few votes", () => {
    const [lo, hi] = wilson(1, 1)!;
    expect(lo).toBeLessThan(0.25);
    expect(hi).toBe(1);
    expect(wilson(0, 0)).toBeNull();
  });
});
