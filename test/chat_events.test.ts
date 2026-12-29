import { describe, it, expect, vi } from "vitest";
import { readEvents, wantsEvents, type ChatEvent } from "../utils/chat_events";
import { eventResponse } from "../utils/event_response";
import { status, toolStatus } from "../utils/status_events";
import { sourceLabel } from "../app/components/source_label";
import { startersFor } from "../utils/workspace";

const idk = (t: string) => t.includes("don't have");
const collect = async (res: Response) => {
  const events: ChatEvent[] = [];
  await readEvents(res.body!, (e) => events.push(e));
  return events;
};

describe("chat event stream", () => {
  it("sends each step once, then the answer with its sources", async () => {
    const sources = [{ id: "c1", source: "github", section: "digital-me — twin" }];
    const res = await eventResponse(
      async () => {
        status("Searching my memory…");
        status("Searching my memory…");
        await Promise.resolve();
        status("Writing the answer…");
        return new Response("I build AI apps ₹", {
          headers: { "X-Sources": encodeURIComponent(JSON.stringify(sources)), "X-Trace-Id": "t1", "X-Model": "m" },
        });
      },
      { isIdk: idk, onCancel: () => {} },
    );
    expect(await collect(res)).toEqual([
      { type: "status", text: "Searching my memory…" },
      { type: "status", text: "Writing the answer…" },
      { type: "answer", text: "I build AI apps ₹", sources, traceId: "t1", model: "m", idk: false },
    ]);
  });

  it("keeps the real HTTP status when the request is refused before the first step", async () => {
    const res = await eventResponse(async () => new Response("{}", { status: 429, headers: { "Retry-After": "30" } }), { isIdk: idk, onCancel: () => {} });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
  });

  it("reports a late failure or a throw as an error event", async () => {
    const late = await eventResponse(
      async () => {
        status("a");
        return new Response(JSON.stringify({ error: "nope" }), { status: 500 });
      },
      { isIdk: idk, onCancel: () => {} },
    );
    expect((await collect(late)).at(-1)).toEqual({ type: "error", status: 500, error: "nope" });
    const thrown = await eventResponse(
      async () => {
        status("a");
        throw new Error("secret detail");
      },
      { isIdk: idk, onCancel: () => {} },
    );
    expect((await collect(thrown)).at(-1)).toEqual({ type: "error", status: 500, error: "Something went wrong." });
  });

  it("cancels the work when the client goes away, and ignores later steps", async () => {
    const onCancel = vi.fn();
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const res = await eventResponse(
      async () => {
        status("a");
        await gate;
        status("b");
        return new Response("late");
      },
      { isIdk: idk, onCancel },
    );
    await res.body!.cancel();
    expect(onCancel).toHaveBeenCalledOnce();
    finish();
    await gate;
  });

  it("reads events split anywhere, even inside a character", async () => {
    const bytes = new TextEncoder().encode(`${JSON.stringify({ type: "status", text: "₹ नमस्ते" })}\n${JSON.stringify({ type: "status", text: "b" })}`);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b]));
        c.close();
      },
    });
    expect(await collect(new Response(body))).toEqual([{ type: "status", text: "₹ नमस्ते" }, { type: "status", text: "b" }]);
  });

  it("is opt-in", () => {
    expect(wantsEvents(null)).toBe(false);
    expect(wantsEvents("*/*")).toBe(false);
    expect(wantsEvents("application/x-ndjson")).toBe(true);
  });
});

describe("labels", () => {
  it("names the app in a tool step", () => {
    expect(toolStatus("github")).toBe("Checking GitHub…");
    expect(toolStatus("my_wiki")).toBe("Checking my wiki…");
  });
  it("turns source ids into names a visitor knows", () => {
    expect(["me.json", "resume.pdf", "mcp:notes:notes", "github"].map(sourceLabel)).toEqual(["Profile", "Resume", "Notes", "GitHub"]);
  });
  it("uses a mode's own example questions, then the built-in ones", () => {
    expect(startersFor({ id: "recruiter", starters: ["Mine?"] })).toEqual(["Mine?"]);
    expect(startersFor({ id: "recruiter" })).toContain("What's your tech stack?");
    expect(startersFor({ id: "custom" })).toEqual(startersFor({ id: "default" }));
  });
});
