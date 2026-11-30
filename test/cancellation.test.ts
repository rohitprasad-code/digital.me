import { describe, it, expect } from "vitest";
import { isAbortError } from "../model/providers/provider";
import { StageTimer } from "../utils/stage_timer";

describe("isAbortError", () => {
  it("trusts our own signal over the error's wording", () => {
    const ctrl = new AbortController();
    const err = new Error("Request was aborted.");
    expect(isAbortError(err, ctrl.signal)).toBe(false); // not cancelled by us
    ctrl.abort();
    expect(isAbortError(new Error("anything"), ctrl.signal)).toBe(true);
  });

  it("does not treat a timeout that mentions 'aborted' as a cancel", () => {
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    expect(isAbortError(timeout)).toBe(false);
  });

  it("recognises a DOM AbortError without a signal", () => {
    const ctrl = new AbortController();
    ctrl.abort();
    let caught: unknown;
    try {
      ctrl.signal.throwIfAborted();
    } catch (e) {
      caught = e;
    }
    expect(isAbortError(caught)).toBe(true);
  });
});

describe("StageTimer", () => {
  it("adds repeated stages together and reports a total", async () => {
    const t = new StageTimer();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await t.time("generate", () => wait(20));
    await t.time("generate", () => wait(20));
    const m = t.summary().match(/generate=(\d+)ms .*total=(\d+)ms/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(35);
    expect(Number(m![2])).toBeGreaterThanOrEqual(Number(m![1]));
  });

  it("still records the time when the call throws", async () => {
    const t = new StageTimer();
    await expect(t.time("grounding", async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(t.summary()).toMatch(/grounding=\d+ms/);
  });
});
