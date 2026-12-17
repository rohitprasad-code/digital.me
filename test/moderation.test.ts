import { describe, it, expect, afterEach } from "vitest";
import { parseGuardReply, shouldModerate, moderationMode, moderateInput, describeCategories } from "../model/middleware/moderation";

const reply = (content: string, status = 200) =>
  (async () => new Response(JSON.stringify({ message: { content } }), { status })) as unknown as typeof fetch;

describe("parseGuardReply", () => {
  it("reads safe and unsafe replies", () => {
    expect(parseGuardReply("safe")).toEqual({ flagged: false, categories: [] });
    expect(parseGuardReply("\n\nunsafe\nS10")).toEqual({ flagged: true, categories: ["S10"] });
    expect(parseGuardReply("unsafe\nS1,s10,S1")).toEqual({ flagged: true, categories: ["S1", "S10"] });
  });
  it("names categories", () => {
    expect(describeCategories(["S10", "S5"])).toBe("S10 hate, S5 defamation");
  });
});

describe("who gets checked", () => {
  afterEach(() => delete process.env.MODERATION);
  it("is off by default", () => {
    expect(moderationMode()).toBe("off");
    expect(shouldModerate("public")).toBe(false);
  });
  it("public mode skips only the owner", () => {
    expect(shouldModerate("public", "public")).toBe(true);
    expect(shouldModerate("recruiter", "public")).toBe(true);
    expect(shouldModerate("owner", "public")).toBe(false);
  });
  it("on checks everyone", () => {
    process.env.MODERATION = "on";
    expect(shouldModerate("owner")).toBe(true);
  });
});

describe("moderateInput", () => {
  it("flags what the classifier calls unsafe", async () => {
    const r = await moderateInput("x", reply("unsafe\nS10"));
    expect(r.flagged).toBe(true);
    expect(r.categories).toEqual(["S10"]);
    expect(r.error).toBeUndefined();
  });
  it("lets the message through when the classifier fails", async () => {
    const r = await moderateInput("x", reply("", 500));
    expect(r).toMatchObject({ flagged: false, error: "HTTP 500" });
    const down = await moderateInput("x", (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
    expect(down).toMatchObject({ flagged: false, error: "ECONNREFUSED" });
  });
});

describe("replyFor", () => {
  it("answers self-harm with a helpline, everything else with a short refusal", async () => {
    const { replyFor, BLOCKED_REPLY } = await import("../model/middleware/moderation");
    expect(replyFor(["S11"])).toContain("14416");
    expect(replyFor(["S10"])).toBe(BLOCKED_REPLY);
  });
});
