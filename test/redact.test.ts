import { describe, it, expect } from "vitest";
import { redact, redactValue, REDACTED } from "../utils/redact";

describe("redact", () => {
  it("emails", () => {
    expect(redact("mail me at jane.doe+jobs@example.co.in today")).toBe("mail me at [EMAIL] today");
    expect(redact("A@B.io and x_y@sub.domain.org")).toBe("[EMAIL] and [EMAIL]");
  });

  it("Indian phone numbers in common formats", () => {
    for (const n of ["+91 98765 43210", "+91-9876543210", "+919876543210", "919876543210", "09876543210", "9876543210", "98765-43210", "0091 9876543210"]) {
      expect(redact(`call ${n} now`), n).toBe("call [PHONE] now");
    }
  });

  it("international phone numbers", () => {
    expect(redact("US: +1 (415) 555-2671")).toBe("US: [PHONE]");
    expect(redact("UK +44 20 7946 0958.")).toBe("UK [PHONE].");
  });

  it("GitHub tokens", () => {
    expect(redact(`token ghp_${"a".repeat(36)} end`)).not.toContain("ghp_");
    expect(redact(`github_pat_${"A1_".repeat(20)}`)).toBe(REDACTED);
  });

  it("API keys", () => {
    for (const k of [`sk-ant-api03-${"x".repeat(40)}`, `sk-proj-${"y".repeat(40)}`, `gsk_${"Z".repeat(40)}`, `AIza${"b".repeat(35)}`, "AKIAIOSFODNN7EXAMPLE", `hf_${"c".repeat(34)}`, `xoxb-${"1".repeat(12)}-abc`]) {
      expect(redact(`key=${k};`), k).toBe(`key=${REDACTED};`);
    }
  });

  it("bearer tokens and JWTs", () => {
    expect(redact("Authorization: Bearer abcdef0123456789abcdef")).toBe(`Authorization: Bearer ${REDACTED}`);
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(redact(`jwt ${jwt}`)).toBe(`jwt ${REDACTED}`);
  });

  it("secrets in URLs, keeping the rest of the URL", () => {
    expect(redact("GET https://api.x.com/v1?user=7&access_token=abc123&page=2")).toBe(
      `GET https://api.x.com/v1?user=7&access_token=${REDACTED}&page=2`,
    );
    expect(redact("https://maps.googleapis.com/?key=SECRETVALUE")).toBe(`https://maps.googleapis.com/?key=${REDACTED}`);
    expect(redact("postgres://admin:hunter2@db.local:5432/app")).toBe(`postgres://${REDACTED}@db.local:5432/app`);
  });

  it("leaves ordinary log text alone", () => {
    const keep = [
      "Chat /timing: model=groq/openai/gpt-oss-120b generate=6398ms grounding=8016ms total=70807ms",
      "chunk 41d36c84-219d-427f-afa6-559a50974c7a score 0.016",
      "Ran 11.13 km on 2026-12-13 at 06:41, 1797457786 trace",
      "recall@10 went from 0.80 to 0.66 over 52 questions",
      "visit https://rohitprasad.dev/projects?tab=ai&page=2",
      "commit 02a7b0d fixed the router",
    ];
    for (const line of keep) expect(redact(line), line).toBe(line);
  });

  it("redacts nested values and errors", () => {
    const v = redactValue({ q: "I'm at a@b.com", list: ["+91 98765 43210"], n: 3 }) as Record<string, unknown>;
    expect(v).toEqual({ q: "I'm at [EMAIL]", list: ["[PHONE]"], n: 3 });
    const e = redactValue(new Error("bad key gsk_" + "q".repeat(30))) as Error;
    expect(e.message).toBe(`bad key ${REDACTED}`);
  });

  it("can be switched off for local debugging", () => {
    process.env.REDACT = "off";
    expect(redact("a@b.com")).toBe("a@b.com");
    delete process.env.REDACT;
  });
});

describe("logger", () => {
  it("drops log lines older than the retention window and keeps undated lines", async () => {
    const { pruneLogLines } = await import("../utils/logger");
    const log = ["[2026-10-01 10:00:00 IST] [INFO]\told", "  continuation", "[2026-12-10 10:00:00 IST] [INFO]\tnew"].join("\n");
    expect(pruneLogLines(log, new Date("2026-12-17T00:00:00Z"), 30)).toBe(["  continuation", "[2026-12-10 10:00:00 IST] [INFO]\tnew"].join("\n"));
  });

  it("redacts what is written to a patched stream", async () => {
    const { patchStream } = await import("../utils/logger");
    const seen: string[] = [];
    const stream = { write: (chunk: string) => (seen.push(chunk), true) } as unknown as NodeJS.WriteStream;
    patchStream(stream, (t) => t.trim());
    stream.write("  visitor wrote: reach me at +91 98765 43210 or x@y.com  ");
    stream.write(Buffer.from("Bearer abcdefghijklmnop0123"));
    expect(seen).toEqual(["visitor wrote: reach me at [PHONE] or [EMAIL]", "Bearer [REDACTED]"]);
  });
});

describe("tracing redaction", () => {
  it("stores redacted attributes and error messages", async () => {
    const sent: Uint8Array[] = [];
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_u: string, init: { body: Uint8Array }) => (sent.push(init.body), new Response(""))) as unknown as typeof fetch;
    const { withTrace, withSpan } = await import("../utils/tracing");
    await withTrace("chat.request", { "input.value": "I'm a recruiter, email me at hr@acme.com or +91 98765 43210" }, async () => {
      await withSpan("tool.call", {}, async () => { throw new Error("401 for key gsk_" + "k".repeat(30)); }).catch(() => {});
    });
    await new Promise((r) => setTimeout(r, 120));
    globalThis.fetch = realFetch;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    const body = Buffer.from(sent[0]).toString("latin1");
    expect(body).toContain("[EMAIL]");
    expect(body).toContain("[PHONE]");
    expect(body).not.toContain("hr@acme.com");
    expect(body).not.toContain("gsk_");
  });
});

describe("hallucination log redaction", () => {
  it("redacts the question, answer and feedback before storing", async () => {
    const { VectorStore } = await import("../memory/vector_store/index");
    const calls: unknown[][] = [];
    const vs = Object.create(VectorStore.prototype) as InstanceType<typeof VectorStore>;
    (vs as unknown as { store: unknown }).store = { logHallucination: async (...a: unknown[]) => void calls.push(a) };
    await vs.logHallucination("reach me at a@b.com", "call +91 98765 43210", false, "key gsk_" + "z".repeat(30));
    expect(calls[0]).toEqual(["reach me at [EMAIL]", "call [PHONE]", false, `key ${REDACTED}`]);
  });
});
