import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createModelSelector, rankModels, type ModelInfo } from "../model/providers/model_selector";
import { stableFlashVersion } from "../model/providers/gemini/model_selector";

describe("rankModels", () => {
  it("ranks by preference, then score, then newest, then context", () => {
    const models = [
      { id: "other", score: 99, createdAt: 9, contextWindow: 9 },
      { id: "b-old", createdAt: 1 },
      { id: "b-new", createdAt: 2 },
      { id: "a", createdAt: 0 },
    ];
    expect(rankModels(models, [/^a/, /^b/])).toBe("a");
    expect(rankModels(models.slice(0, 3), [/^a/, /^b/])).toBe("b-new");
    expect(rankModels([{ id: "x", score: 1 }, { id: "y", score: 2 }])).toBe("y");
    expect(rankModels([{ id: "x", contextWindow: 8 }, { id: "y", contextWindow: 128 }])).toBe("y");
  });

  it("skips ineligible models and returns null when none are left", () => {
    expect(rankModels([{ id: "nomic-embed-text", eligible: false }, { id: "llama3" }])).toBe("llama3");
    expect(rankModels([{ id: "nomic-embed-text", eligible: false }])).toBeNull();
  });
});

describe("createModelSelector", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    delete process.env.TEST_MODEL;
    delete process.env.TEST_MODEL_OLD;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  const make = (listModels: () => Promise<ModelInfo[]>) =>
    createModelSelector({
      provider: "test",
      envVars: ["TEST_MODEL", "TEST_MODEL_OLD"],
      fallback: "safe-default",
      listModels,
    });

  it("uses an explicit request, then env vars in order, without listing", async () => {
    const list = vi.fn(async () => [{ id: "listed" }]);
    const selector = make(list);
    process.env.TEST_MODEL_OLD = "old-name";
    expect(await selector.resolve()).toBe("old-name");
    process.env.TEST_MODEL = "new-name";
    expect(await selector.resolve()).toBe("new-name");
    expect(await selector.resolve("requested")).toBe("requested");
    expect(list).not.toHaveBeenCalled();
  });

  it('treats "auto" as auto-select and caches the pick', async () => {
    process.env.TEST_MODEL = "auto";
    const list = vi.fn(async () => [{ id: "older", createdAt: 1 }, { id: "newest", createdAt: 2 }]);
    const selector = make(list);
    expect(await selector.resolve()).toBe("newest");
    expect(await selector.resolve()).toBe("newest");
    expect(list).toHaveBeenCalledTimes(1);
    selector.reset();
    await selector.resolve();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("verify() checks the chosen model exists, accepting aliases", async () => {
    process.env.TEST_MODEL = "llama3";
    const ok = make(async () => [{ id: "llama3:latest", aliases: ["llama3"] }]);
    expect(await ok.verify()).toBe("llama3");
    process.env.TEST_MODEL = "retired";
    await expect(make(async () => [{ id: "current" }]).verify()).rejects.toMatchObject({ status: 404 });
    await expect(make(async () => { throw new Error("401"); }).verify()).rejects.toThrow("401");
  });

  it("shares one listing between resolve() and verify(), and retries after a failure", async () => {
    let calls = 0;
    const selector = make(async () => {
      calls++;
      if (calls === 1) throw new Error("flaky");
      return [{ id: "m" }];
    });
    expect(await selector.resolve()).toBe("safe-default"); // first listing failed
    expect(await selector.resolve()).toBe("m"); // failure wasn't cached
    await selector.verify();
    expect(calls).toBe(2);
  });

  it("falls back when listing fails or lists nothing", async () => {
    expect(await make(async () => { throw new Error("401"); }).resolve()).toBe("safe-default");
    expect(await make(async () => []).resolve()).toBe("safe-default");
  });
});

describe("Gemini stableFlashVersion", () => {
  it("accepts only stable flash ids", () => {
    expect(stableFlashVersion("gemini-2.5-flash")).toEqual([2, 5]);
    expect(stableFlashVersion("gemini-3-flash")).toEqual([3]);
    expect(stableFlashVersion("gemini-2.5-flash-lite")).toBeNull();
    expect(stableFlashVersion("gemini-2.5-flash-preview-05-20")).toBeNull();
    expect(stableFlashVersion("gemini-2.5-pro")).toBeNull();
  });
});
