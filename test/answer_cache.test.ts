import { describe, expect, it } from "vitest";
import { cacheMode, cacheThreshold, cosine, exactKey, isTimeSensitive, normalizeQuestion, skipReason } from "../memory/answer_cache";
import { pickThreshold } from "../eval/cache_threshold";

const scope = { mode: "default", viewer: "public", promptVersion: "core@v7", indexVersion: "334@2026-12-18" };

describe("answer cache keys", () => {
  it("ignores case, punctuation and spacing", () => {
    expect(normalizeQuestion("  Where do you WORK?! ")).toBe("where do you work");
    expect(exactKey("Where do you work?", scope)).toBe(exactKey("where do you work", scope));
  });

  it("changes with the prompt, index, mode and viewer", () => {
    const k = exactKey("Where do you work?", scope);
    expect(exactKey("Where do you work?", { ...scope, promptVersion: "core@v8" })).not.toBe(k);
    expect(exactKey("Where do you work?", { ...scope, indexVersion: "335@2026-12-19" })).not.toBe(k);
    expect(exactKey("Where do you work?", { ...scope, mode: "recruiter" })).not.toBe(k);
    expect(exactKey("Where do you work?", { ...scope, viewer: "owner" })).not.toBe(k);
  });
});

describe("what may be cached", () => {
  const base = { turns: 1, category: "static", agentServers: [] as string[], question: "Where did you study?" };

  it("allows a self-contained static question", () => {
    expect(skipReason(base)).toBeNull();
  });

  it("skips follow-ups, other routes, live tools and time questions", () => {
    expect(skipReason({ ...base, turns: 3 })).toBe("follow-up");
    expect(skipReason({ ...base, category: "dynamic" })).toBe("route dynamic");
    expect(skipReason({ ...base, agentServers: ["strava"] })).toBe("live tools");
    expect(skipReason({ ...base, question: "How far was your last run?" })).toBe("time-sensitive");
  });

  it("flags questions relative to today", () => {
    for (const q of ["What did you do yesterday?", "Latest commit?", "How many km this week?", "How old are you?", "What did you ship recently?"]) {
      expect(isTimeSensitive(q)).toBe(true);
    }
    for (const q of ["Where did you study?", "What databases have you used?", "Where do you work now?"]) {
      expect(isTimeSensitive(q)).toBe(false);
    }
  });
});

describe("settings", () => {
  it("defaults to exact matching at 0.92", () => {
    expect(cacheMode({})).toBe("exact");
    expect(cacheMode({ ANSWER_CACHE: "semantic" })).toBe("semantic");
    expect(cacheMode({ ANSWER_CACHE: "off" })).toBe("off");
    expect(cacheThreshold({})).toBe(0.92);
    expect(cacheThreshold({ ANSWER_CACHE_THRESHOLD: "0.97" })).toBe(0.97);
    expect(cacheThreshold({ ANSWER_CACHE_THRESHOLD: "7" })).toBe(0.92);
  });
});

describe("threshold picking", () => {
  it("lands just above the closest lookalike", () => {
    const r = pickThreshold([
      { sim: 0.95, same: true },
      { sim: 0.93, same: true },
      { sim: 0.8, same: true },
      { sim: 0.907, same: false },
      { sim: 0.6, same: false },
    ]);
    expect(r.threshold).toBe(0.91);
    expect(r.caught).toBe(2);
  });

  it("computes cosine similarity", () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
  });
});
