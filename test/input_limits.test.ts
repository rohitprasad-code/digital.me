import { describe, it, expect } from "vitest";
import { checkInputLimits } from "../model/middleware/input_limits";

const L = { messageChars: 100, totalChars: 250, messages: 4 };
const msg = (n: number, role = "user") => ({ role, content: "x".repeat(n) });

describe("checkInputLimits", () => {
  it("accepts normal requests", () => {
    expect(checkInputLimits([msg(50)], L)).toEqual({ ok: true });
    expect(checkInputLimits([msg(90), msg(90, "assistant"), msg(60)], L)).toEqual({ ok: true });
  });
  it("rejects a long newest message", () => {
    expect(checkInputLimits([msg(101)], L)).toMatchObject({ ok: false, reason: "message-too-long" });
  });
  it("rejects a long conversation, even with short newest message", () => {
    expect(checkInputLimits([msg(100), msg(100, "assistant"), msg(60)], L)).toMatchObject({ ok: false, reason: "conversation-too-long" });
  });
  it("rejects too many turns and malformed input", () => {
    expect(checkInputLimits([msg(1), msg(1), msg(1), msg(1), msg(1)], L)).toMatchObject({ ok: false, reason: "too-many-messages" });
    expect(checkInputLimits("hi", L)).toMatchObject({ ok: false, reason: "bad-request" });
  });
  it("has defaults that fit a normal chat", () => {
    expect(checkInputLimits([msg(3000)])).toEqual({ ok: true });
    expect(checkInputLimits([msg(4001)])).toMatchObject({ ok: false });
  });
});
