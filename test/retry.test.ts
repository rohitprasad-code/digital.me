import { describe, it, expect, vi } from "vitest";
import {
  withRetry,
  isRetryableError,
  backoffDelay,
  getRetryAfterMs,
} from "../utils/retry";
import type { ChatResponse } from "../model/providers/provider";

/** An error shaped like the Groq/OpenAI SDK's APIError. */
function apiError(status: number, retryAfterSeconds?: number) {
  const err = new Error(`${status} error`) as Error & { status: number; headers: Headers };
  err.status = status;
  err.headers = new Headers(
    retryAfterSeconds !== undefined ? { "retry-after": String(retryAfterSeconds) } : {},
  );
  return err;
}

/** Fake provider that fails `failures` times with `error`, then answers. */
class FlakyProvider {
  calls = 0;
  constructor(private failures: number, private error: () => Error) {}
  async chat(): Promise<ChatResponse> {
    this.calls++;
    if (this.calls <= this.failures) throw this.error();
    return { content: "ok" };
  }
}

const noSleep = vi.fn(async () => {});

describe("withRetry", () => {
  it("retries a provider that fails twice with 429, then succeeds (3 calls)", async () => {
    const provider = new FlakyProvider(2, () => apiError(429));
    const sleeps: number[] = [];
    const res = await withRetry(() => provider.chat(), {
      retries: 3,
      base: 300,
      sleep: async (ms) => void sleeps.push(ms),
      random: () => 0.5,
    });
    expect(res.content).toBe("ok");
    expect(provider.calls).toBe(3);
    expect(sleeps).toEqual([225, 450]); // 300*2^0 and 300*2^1, half fixed + half jitter
  });

  it("does not retry a 400 (the same request would fail the same way)", async () => {
    const provider = new FlakyProvider(5, () => apiError(400));
    await expect(withRetry(() => provider.chat(), { sleep: noSleep })).rejects.toThrow("400");
    expect(provider.calls).toBe(1);
  });

  it("does not retry a 401", async () => {
    const provider = new FlakyProvider(5, () => apiError(401));
    await expect(withRetry(() => provider.chat(), { sleep: noSleep })).rejects.toThrow();
    expect(provider.calls).toBe(1);
  });

  it("retries 5xx and timeouts", async () => {
    const p5xx = new FlakyProvider(1, () => apiError(503));
    await withRetry(() => p5xx.chat(), { sleep: noSleep });
    expect(p5xx.calls).toBe(2);

    const pTimeout = new FlakyProvider(1, () => new Error("Request timed out."));
    await withRetry(() => pTimeout.chat(), { sleep: noSleep });
    expect(pTimeout.calls).toBe(2);
  });

  it("gives up after `retries` extra attempts", async () => {
    const provider = new FlakyProvider(10, () => apiError(500));
    await expect(withRetry(() => provider.chat(), { retries: 3, sleep: noSleep })).rejects.toThrow();
    expect(provider.calls).toBe(4);
  });

  it("waits for a short retry-after instead of the backoff", async () => {
    const provider = new FlakyProvider(1, () => apiError(429, 2));
    const sleeps: number[] = [];
    await withRetry(() => provider.chat(), { sleep: async (ms) => void sleeps.push(ms), random: () => 0 });
    expect(sleeps).toEqual([2000]);
  });

  it("fails fast on a long retry-after so the caller can fall back (daily limit)", async () => {
    const provider = new FlakyProvider(1, () => apiError(429, 581)); // "try again in 9m41s"
    await expect(withRetry(() => provider.chat(), { sleep: noSleep })).rejects.toThrow("429");
    expect(provider.calls).toBe(1);
  });

  it("stops retrying once the request is cancelled", async () => {
    const ctrl = new AbortController();
    const provider = new FlakyProvider(5, () => apiError(503));
    await expect(
      withRetry(() => provider.chat(), {
        signal: ctrl.signal,
        sleep: async () => ctrl.abort(),
      }),
    ).rejects.toThrow();
    expect(provider.calls).toBe(1);
  });

  it("logs each retry through onRetry", async () => {
    const provider = new FlakyProvider(2, () => apiError(429));
    const onRetry = vi.fn();
    await withRetry(() => provider.chat(), { sleep: noSleep, onRetry });
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry.mock.calls[0][0].attempt).toBe(1);
  });
});

describe("retry helpers", () => {
  it("classifies errors", () => {
    expect(isRetryableError(apiError(429))).toBe(true);
    expect(isRetryableError(apiError(502))).toBe(true);
    expect(isRetryableError(apiError(404))).toBe(false);
    expect(isRetryableError(new Error("fetch failed"))).toBe(true);
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(isRetryableError(abort)).toBe(false);
  });

  it("keeps backoff between half and all of the capped step", () => {
    expect(backoffDelay(0, 300, 4000, () => 0)).toBe(150);
    expect(backoffDelay(0, 300, 4000, () => 1)).toBe(300);
    expect(backoffDelay(10, 300, 4000, () => 1)).toBe(4000); // capped
  });

  it("reads retry-after from Headers or a plain object", () => {
    expect(getRetryAfterMs(apiError(429, 31))).toBe(31000);
    expect(getRetryAfterMs({ headers: { "retry-after": "2" } })).toBe(2000);
    expect(getRetryAfterMs(new Error("x"))).toBeUndefined();
  });
});
