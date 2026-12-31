import { describe, expect, it } from "vitest";
import { MemoryLimitStore, checkLimits, clientIp, limitConfig, msUntilUtcMidnight, recordTokens, take, utcDay } from "../utils/rate_limit";

const cfg = { ...limitConfig({}), capacity: 3, refillPerMs: 3 / 60_000 }; // 3 per minute

describe("token bucket", () => {
  it("allows a burst up to the capacity, then refuses with a wait", () => {
    let b;
    const now = 1_000_000;
    for (let i = 0; i < 3; i++) {
      const r = take(b, now, 3, cfg.refillPerMs);
      expect(r.allowed).toBe(true);
      b = r.bucket;
    }
    const r = take(b, now, 3, cfg.refillPerMs);
    expect(r.allowed).toBe(false);
    expect(r.retryAfterMs).toBe(20_000); // one token refills every 20 s
  });

  it("refills over time but never above the capacity", () => {
    const empty = { tokens: 0, updatedAt: 0 };
    expect(take(empty, 20_000, 3, cfg.refillPerMs).allowed).toBe(true);
    const r = take(empty, 10 * 60_000, 3, cfg.refillPerMs);
    expect(r.bucket.tokens).toBe(2); // capped at 3, minus the one taken
  });
});

describe("checkLimits", () => {
  it("returns 429 details once the bucket is empty", async () => {
    const s = new MemoryLimitStore();
    for (let i = 0; i < 3; i++) expect((await checkLimits("1.2.3.4", cfg, s, 0)).allowed).toBe(true);
    const v = await checkLimits("1.2.3.4", cfg, s, 0);
    expect(v).toMatchObject({ allowed: false, reason: "requests", retryAfterS: 20 });
    expect((await checkLimits("5.6.7.8", cfg, s, 0)).allowed).toBe(true); // other addresses unaffected
  });

  it("enforces the daily token quota until UTC midnight", async () => {
    const s = new MemoryLimitStore();
    const now = Date.UTC(2026, 11, 18, 22, 0, 0);
    await recordTokens("1.2.3.4", cfg.dailyTokens, s, now);
    const v = await checkLimits("1.2.3.4", cfg, s, now);
    expect(v).toMatchObject({ allowed: false, reason: "daily_tokens", retryAfterS: 2 * 3600 });
    expect((await checkLimits("1.2.3.4", cfg, s, Date.UTC(2026, 11, 19, 0, 0, 1))).allowed).toBe(true);
  });

  it("enforces the global quota across addresses", async () => {
    const s = new MemoryLimitStore();
    await recordTokens("a", cfg.globalDailyTokens, s, 0);
    expect(await checkLimits("b", cfg, s, 0)).toMatchObject({ allowed: false, reason: "global_tokens" });
  });

  it("two in-memory instances each allow the full limit", async () => {
    const a = new MemoryLimitStore();
    const b = new MemoryLimitStore();
    let allowed = 0;
    for (let i = 0; i < 6; i++) if ((await checkLimits("1.2.3.4", cfg, i % 2 ? a : b, 0)).allowed) allowed++;
    expect(allowed).toBe(6); // double the limit of 3
  });
});

describe("helpers", () => {
  it("prefers the proxy's client address", () => {
    expect(clientIp(new Headers({ "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 10.0.0.1" }))).toBe("1.1.1.1");
    expect(clientIp(new Headers())).toBe("unknown");
  });

  it("reads settings", () => {
    expect(limitConfig({}).capacity).toBe(20);
    expect(limitConfig({}).dailyTokens).toBe(40_000);
    expect(limitConfig({}).globalDailyTokens).toBe(200_000);
    expect(limitConfig({ RATE_LIMIT: "off" }).enabled).toBe(false);
    expect(limitConfig({ RATE_LIMIT_REQUESTS: "5", RATE_LIMIT_WINDOW_S: "60" }).refillPerMs).toBeCloseTo(5 / 60_000);
    expect(utcDay(Date.UTC(2026, 0, 2, 23))).toBe("2026-01-02");
    expect(msUntilUtcMidnight(Date.UTC(2026, 0, 2, 23))).toBe(3600_000);
  });
});
