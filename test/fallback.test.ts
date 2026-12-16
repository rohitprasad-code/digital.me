import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  runWithFallback,
  streamWithFallback,
  preferFirst,
  isPersistentFailure,
  isCoolingDown,
  resetCooldowns,
  trackModelUsed,
  recordModelUsed,
  describeModelUsed,
  type ProviderEntry,
} from "../model/providers/fallback";

type Fn = () => Promise<string>;
const entries = (fns: Record<string, Fn>): ProviderEntry<Fn>[] =>
  Object.entries(fns).map(([name, fn]) => ({ name, get: () => fn }));
const httpError = (status: number, message = `HTTP ${status}`) =>
  Object.assign(new Error(message), { status });

beforeEach(() => {
  resetCooldowns();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("isPersistentFailure", () => {
  it("flags auth, billing and missing-model errors, not transient ones", () => {
    expect(isPersistentFailure(httpError(401))).toBe(true);
    expect(isPersistentFailure(httpError(404))).toBe(true);
    expect(isPersistentFailure(httpError(400, "Your credit balance is too low"))).toBe(true);
    expect(isPersistentFailure(httpError(429, "You exceeded your current quota"))).toBe(true);
    expect(isPersistentFailure(httpError(429, "rate limited, retry soon"))).toBe(false);
    // Groq's per-minute limit links to its billing page but is over in seconds.
    expect(
      isPersistentFailure(
        httpError(429, "Rate limit reached on tokens per minute (TPM). Please try again in 7.5s. Need more tokens? Upgrade at https://console.groq.com/settings/billing"),
      ),
    ).toBe(false);
    expect(isPersistentFailure(httpError(400, "messages: field required"))).toBe(false);
    expect(isPersistentFailure(httpError(503))).toBe(false);
    expect(isPersistentFailure(new Error("fetch failed"))).toBe(false);
  });
});

describe("runWithFallback", () => {
  it("returns the first success and cools down a persistently failing provider", async () => {
    const dead = vi.fn(async () => { throw httpError(401); });
    const live = vi.fn(async () => "ok");
    const providers = entries({ dead, live });

    expect(await runWithFallback(providers, (fn) => fn(), { kind: "chat" })).toBe("ok");
    expect(isCoolingDown("chat", "dead")).toBe(true);
    expect(isCoolingDown("embed", "dead")).toBe(false); // cooldowns are per kind

    await runWithFallback(providers, (fn) => fn(), { kind: "chat" });
    expect(dead).toHaveBeenCalledTimes(1); // skipped on the second request
    expect(live).toHaveBeenCalledTimes(2);
  });

  it("does not cool down after a transient failure", async () => {
    const flaky = vi.fn(async () => { throw httpError(503); });
    await runWithFallback(entries({ flaky, live: async () => "ok" }), (fn) => fn(), { kind: "chat" });
    expect(isCoolingDown("chat", "flaky")).toBe(false);
  });

  it("still tries cooling providers when every provider is cooling", async () => {
    let fixed = false;
    const only = vi.fn(async () => {
      if (!fixed) throw httpError(401);
      return "recovered";
    });
    const providers = entries({ only });
    await expect(runWithFallback(providers, (fn) => fn(), { kind: "chat" })).rejects.toThrow(
      "All LLM providers failed for chat",
    );
    fixed = true; // e.g. a new key was set
    expect(await runWithFallback(providers, (fn) => fn(), { kind: "chat" })).toBe("recovered");
    expect(isCoolingDown("chat", "only")).toBe(false);
  });

  it("stops at a cancelled request instead of calling the next provider", async () => {
    const next = vi.fn(async () => "should not run");
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(
      runWithFallback(
        entries({ first: async () => { throw abort; }, next }),
        (fn) => fn(),
        { kind: "chat", isAbort: (e) => e === abort },
      ),
    ).rejects.toBe(abort);
    expect(next).not.toHaveBeenCalled();
  });
});

describe("streamWithFallback", () => {
  async function collect(it: AsyncIterable<string>) {
    const out: string[] = [];
    for await (const chunk of it) out.push(chunk);
    return out;
  }

  type Open = () => AsyncIterable<string>;
  const streams = (opens: Record<string, Open>): ProviderEntry<Open>[] =>
    Object.entries(opens).map(([name, open]) => ({ name, get: () => open }));

  it("falls back when a provider fails before its first chunk", async () => {
    const out = await collect(
      streamWithFallback(
        streams({
          broken: async function* () { throw httpError(401); },
          live: async function* () { yield "a"; yield "b"; },
        }),
        (open) => open(),
        { kind: "chat" },
      ),
    );
    expect(out).toEqual(["a", "b"]);
  });

  it("does not switch providers mid-reply", async () => {
    const backup = vi.fn(async function* () { yield "other answer"; });
    const run = collect(
      streamWithFallback(
        streams({
          partial: async function* () { yield "half"; throw httpError(503); },
          backup,
        }),
        (open) => open(),
        { kind: "chat" },
      ),
    );
    await expect(run).rejects.toThrow("HTTP 503");
    expect(backup).not.toHaveBeenCalled();
  });
});

describe("preferFirst", () => {
  it("moves the preferred provider to the front, keeping the rest in order", () => {
    const names = preferFirst(entries({ a: async () => "", b: async () => "", c: async () => "" }), "c")
      .map((p) => p.name);
    expect(names).toEqual(["c", "a", "b"]);
  });
});

describe("trackModelUsed", () => {
  it("reports the provider and model of the last successful call", async () => {
    const providers: ProviderEntry<() => Promise<{ content: string; model: string }>>[] = [
      { name: "dead", get: () => async () => { throw httpError(401); } },
      { name: "gemini", get: () => async () => ({ content: "hi", model: "gemini-3.5-flash-lite" }) },
    ];
    const { result, used } = await trackModelUsed(() =>
      runWithFallback(providers, (fn) => fn(), { kind: "chat" }),
    );
    expect(result.content).toBe("hi");
    expect(used).toEqual({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(describeModelUsed(used)).toBe("gemini/gemini-3.5-flash-lite");
  });

  it("keeps concurrent requests apart and ignores calls outside tracking", async () => {
    recordModelUsed("outside", "x");
    const [a, b] = await Promise.all([
      trackModelUsed(async () => { await new Promise((r) => setTimeout(r, 5)); recordModelUsed("a", "m1"); }),
      trackModelUsed(async () => { recordModelUsed("b"); }),
    ]);
    expect(a.used).toEqual({ provider: "a", model: "m1" });
    expect(describeModelUsed(b.used)).toBe("b");
    expect(describeModelUsed(undefined)).toBe("unknown");
  });
});

describe("optionsForProvider", () => {
  it("keeps a model name only for the provider it was meant for", async () => {
    const { optionsForProvider } = await import("../model/providers/provider");
    const opts = { model: "openai/gpt-oss-20b", temperature: 0 };
    expect(optionsForProvider("groq", "groq", opts)).toBe(opts);
    expect(optionsForProvider("groq", "gemini", opts)).toEqual({ temperature: 0 });
    expect(optionsForProvider("groq", "ollama", { temperature: 0 })).toEqual({ temperature: 0 });
    expect(optionsForProvider("groq", "gemini", undefined)).toBeUndefined();
  });
});
