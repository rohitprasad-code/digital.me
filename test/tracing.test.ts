import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withTrace, withSpan, startSpan } from "../utils/tracing";
import { encodeTrace } from "../utils/tracing/otlp";

describe("tracing", () => {
  const sent: Uint8Array[] = [];
  beforeEach(() => {
    sent.length = 0;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: Uint8Array }) => {
      sent.push(init.body);
      return new Response("", { status: 200 });
    }));
  });
  afterEach(() => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    vi.unstubAllGlobals();
  });

  const flush = () => new Promise((r) => setTimeout(r, 120));

  it("sends one trace with nested spans after the root ends", async () => {
    const result = await withTrace("chat.request", { "session.id": "s1" }, async () => {
      await withSpan("retrieval", {}, () => withSpan("rerank", {}, async () => "ok"));
      await Promise.all([withSpan("tool.call", { "tool.name": "a" }, async () => 1), withSpan("tool.call", { "tool.name": "b" }, async () => 2)]);
      return "answer";
    });
    expect(result).toBe("answer");
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = Buffer.from(sent[0]).toString("latin1");
    for (const name of ["chat.request", "retrieval", "rerank", "tool.call", "session.id", "digital-me"]) expect(body).toContain(name);
  });

  it("marks a failed span and still rethrows", async () => {
    await expect(withTrace("chat.request", {}, () => withSpan("gen_ai.chat", {}, async () => { throw new Error("HTTP 429"); }))).rejects.toThrow("HTTP 429");
    await flush();
    expect(Buffer.from(sent[0]).toString("latin1")).toContain("HTTP 429");
  });

  it("does nothing without an endpoint, and spans outside a trace just run", async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    expect(await withTrace("x", {}, async () => 5)).toBe(5);
    expect(await withSpan("y", {}, async () => 6)).toBe(6);
    startSpan("z").end();
    await flush();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never lets a collector failure reach the caller", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await withTrace("chat.request", {}, async () => "fine")).toBe("fine");
    await flush();
    warn.mockRestore();
  });
});

describe("encodeTrace", () => {
  it("writes the trace id, parent link and attributes", () => {
    const traceId = Buffer.alloc(16, 1);
    const root = Buffer.alloc(8, 2);
    const child = Buffer.alloc(8, 3);
    const bytes = Buffer.from(encodeTrace("svc", traceId, [
      { name: "root", spanId: root, startMs: 1, endMs: 2, attrs: { n: 3, f: 0.5, b: true } },
      { name: "child", spanId: child, parent: root, startMs: 1, endMs: 2, attrs: {}, error: "boom" },
    ]));
    expect(bytes.includes(traceId)).toBe(true);
    // The child carries the root's id as parent_span_id (field 4, length 8).
    expect(bytes.includes(Buffer.concat([Buffer.from([0x22, 8]), root]))).toBe(true);
    expect(bytes.toString("latin1")).toContain("boom");
  });
});
