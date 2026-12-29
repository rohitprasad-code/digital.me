import { describe, expect, it } from "vitest";
import { HISTORY_LIMITS, parseChat, retryWhen, turnsToSend, type Message } from "../utils/chat_session";
import { LIMITS, checkInputLimits } from "../model/middleware/input_limits";

const user = (content: string): Message => ({ role: "user", content });
const twin = (content: string): Message => ({ role: "assistant", content });
const notice = (content: string, retry?: string): Message => ({ role: "assistant", content, uiOnly: true, retry });

describe("turnsToSend", () => {
  it("sends the conversation, then the question, with only role and content", () => {
    const answer = { ...twin("At TCS"), traceId: "t1", sources: [] };
    expect(turnsToSend([user("Where do you work?"), answer], "Since when?")).toEqual([
      { role: "user", content: "Where do you work?" },
      { role: "assistant", content: "At TCS" },
      { role: "user", content: "Since when?" },
    ]);
  });

  it("leaves out notices and the questions that got no answer", () => {
    const messages = [user("stopped"), notice("⏹ Stopped.", "stopped"), user("a"), twin("b"), user("failed"), notice("⚠️ Connection interrupted.", "failed")];
    expect(turnsToSend(messages, "c").map((m) => m.content)).toEqual(["a", "b", "c"]);
  });

  it("drops the oldest exchanges first and keeps whole ones", () => {
    const messages = [user("q1"), twin("a1"), user("q2"), twin("a2")];
    expect(turnsToSend(messages, "q3", { turns: 4, chars: 1000 }).map((m) => m.content)).toEqual(["q2", "a2", "q3"]);
    expect(turnsToSend(messages, "q3", { turns: 40, chars: 7 }).map((m) => m.content)).toEqual(["q2", "a2", "q3"]);
  });

  it("always sends the question, and never more than the server accepts", () => {
    expect(turnsToSend([user("q"), twin("a")], "x".repeat(HISTORY_LIMITS.chars + 1))).toHaveLength(1);
    const long = Array.from({ length: 200 }, (_, i) => (i % 2 ? twin("a".repeat(900)) : user("q".repeat(100))));
    const sent = turnsToSend(long, "x".repeat(LIMITS.messageChars));
    expect(sent.length).toBeGreaterThan(1);
    expect(checkInputLimits(sent)).toEqual({ ok: true });
  });
});

describe("parseChat", () => {
  const stored = (messages: unknown) => JSON.stringify({ sessionId: "s1", messages });

  it("restores a conversation, but never reads an old answer aloud", () => {
    const chat = parseChat(stored([user("a"), { ...twin("b"), spoken: true, traceId: "t" }]));
    expect(chat.sessionId).toBe("s1");
    expect(chat.messages[1]).toMatchObject({ content: "b", traceId: "t" });
    expect(chat.messages[1].spoken).toBeUndefined();
  });

  it("offers to ask again when the page was reloaded mid-answer", () => {
    const last = parseChat(stored([user("a")])).messages.at(-1);
    expect(last).toMatchObject({ role: "assistant", uiOnly: true, retry: "a" });
  });

  it("starts a new conversation when nothing usable is stored", () => {
    for (const raw of [null, "not json", "{}", "null", stored([{ role: "system", content: "x" }]), stored([null])]) {
      const chat = parseChat(raw);
      expect(chat.messages).toEqual([]);
      expect(chat.sessionId).toBeTruthy();
    }
  });
});

it("says when to try again", () => {
  expect([0, 30, 600, 7200].map(retryWhen)).toEqual(["a little later", "in about 30 seconds", "in about 10 minutes", "in about 2 hours"]);
});
