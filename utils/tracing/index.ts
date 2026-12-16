/**
 * Request tracing. One trace per chat request; each step wraps itself once in
 * `withSpan`, and AsyncLocalStorage makes nested steps children of whatever
 * span is running, so callers never pass spans around.
 *
 * Spans are sent when the root span ends, as OTLP protobuf, to
 * OTEL_EXPORTER_OTLP_ENDPOINT (e.g. http://localhost:6006 for Phoenix).
 * With no endpoint set, tracing records nothing and costs almost nothing.
 */
import { AsyncLocalStorage } from "async_hooks";
import { randomBytes } from "crypto";
import { encodeTrace, type Attr, type SpanSpec } from "./otlp";
import { redact } from "../redact";

export interface Span {
  /** Hex trace id, or "" when tracing is off. */
  readonly traceId: string;
  /** Adds attributes; undefined values are skipped. */
  set(attrs: Record<string, Attr | undefined | null>): void;
  /** Marks the span as failed without ending it. */
  fail(message: string): void;
}

interface TraceState {
  traceId: Buffer;
  spans: SpanSpec[];
}

interface Active {
  trace: TraceState;
  spanId: Buffer;
}

const NOOP: Span = { traceId: "", set() {}, fail() {} };
const storage = new AsyncLocalStorage<Active>();

/** Longest string kept in one attribute, so a big context can't bloat a trace. */
const MAX_ATTR_CHARS = 4000;

function endpoint(): string | null {
  const url = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  return url && process.env.TRACING !== "off" ? url.replace(/\/$/, "") : null;
}

export function tracingEnabled(): boolean {
  return endpoint() !== null;
}

function makeSpan(spec: SpanSpec, traceId = ""): Span {
  return {
    traceId,
    set(attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || (typeof v === "number" && !Number.isFinite(v))) continue;
        if (typeof v !== "string") {
          spec.attrs[k] = v;
          continue;
        }
        // Traces hold questions, answers and retrieved chunks: redact before storing.
        const clean = redact(v);
        spec.attrs[k] = clean.length > MAX_ATTR_CHARS ? `${clean.slice(0, MAX_ATTR_CHARS)}…` : clean;
      }
    },
    fail(message) {
      spec.error = redact(message) || "error";
    },
  };
}

/**
 * Attaches a human judgement to a trace (Phoenix trace annotation), e.g. a
 * visitor's thumbs up or down. Returns false when tracing is off or the
 * collector refuses it; never throws.
 */
export async function annotateTrace(
  traceId: string,
  name: string,
  result: { label?: string; score?: number; explanation?: string },
): Promise<boolean> {
  const url = endpoint();
  if (!url || !/^[0-9a-f]{32}$/.test(traceId)) return false;
  try {
    const res = await fetch(`${url}/v1/trace_annotations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: [{
          trace_id: traceId,
          name,
          annotator_kind: "HUMAN",
          result: { ...result, explanation: result.explanation ? redact(result.explanation) : undefined },
        }],
      }),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function run<T>(
  trace: TraceState,
  parent: Buffer | undefined,
  name: string,
  attrs: Record<string, Attr | undefined | null>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const spec: SpanSpec = { name, spanId: randomBytes(8), parent, startMs: Date.now(), endMs: 0, attrs: {} };
  const span = makeSpan(spec, trace.traceId.toString("hex"));
  span.set(attrs);
  try {
    return await storage.run({ trace, spanId: spec.spanId }, () => fn(span));
  } catch (err) {
    if (!spec.error) span.fail(err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    spec.endMs = Date.now();
    trace.spans.push(spec);
  }
}

/**
 * Runs `fn` as the root span of a new trace, then sends the trace. Send
 * failures are logged once and never reach the caller.
 */
export async function withTrace<T>(
  name: string,
  attrs: Record<string, Attr | undefined | null>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const url = endpoint();
  if (!url) return fn(NOOP);
  const trace: TraceState = { traceId: randomBytes(16), spans: [] };
  try {
    return await run(trace, undefined, name, attrs, fn);
  } finally {
    void exportTrace(url, trace);
  }
}

/**
 * Runs `fn` as a child of the current span. Outside a trace it just runs `fn`,
 * so library code can wrap itself unconditionally.
 */
export function withSpan<T>(
  name: string,
  attrs: Record<string, Attr | undefined | null>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const active = storage.getStore();
  if (!active) {
    // Start the work now, as an unwrapped call would: deferring it a tick
    // changes timing (an abort fired meanwhile would be missed).
    try {
      return Promise.resolve(fn(NOOP));
    } catch (err) {
      return Promise.reject(err);
    }
  }
  return run(active.trace, active.spanId, name, attrs, fn);
}

/**
 * For streams and other work that outlives one awaited call: starts a child
 * span now and returns it with an `end` to call when the work finishes.
 */
export function startSpan(name: string, attrs: Record<string, Attr | undefined | null> = {}): Span & { end(): void } {
  const active = storage.getStore();
  if (!active) return { ...NOOP, end() {} };
  const spec: SpanSpec = { name, spanId: randomBytes(8), parent: active.spanId, startMs: Date.now(), endMs: 0, attrs: {} };
  const span = makeSpan(spec);
  span.set(attrs);
  let ended = false;
  return {
    ...span,
    end() {
      if (ended) return;
      ended = true;
      spec.endMs = Date.now();
      active.trace.spans.push(spec);
    },
  };
}

/** Adds attributes to the span that is running now, if any. */
export function currentSpanSet(attrs: Record<string, Attr | undefined | null>): void {
  const active = storage.getStore();
  if (!active) return;
  const spec = active.trace.spans.find((s) => s.spanId.equals(active.spanId));
  if (spec) makeSpan(spec).set(attrs);
}

let warned = false;

async function exportTrace(url: string, trace: TraceState): Promise<void> {
  // A stream may still be running when the request handler returns; give
  // late spans a moment, then send whatever has ended.
  await new Promise((r) => setTimeout(r, 50));
  if (trace.spans.length === 0) return;
  try {
    const res = await fetch(`${url}/v1/traces`, {
      method: "POST",
      headers: { "Content-Type": "application/x-protobuf" },
      body: Buffer.from(encodeTrace(process.env.OTEL_SERVICE_NAME || "digital-me", trace.traceId, trace.spans)),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn(`Tracing: could not send to ${url} (${err instanceof Error ? err.message : err}); later failures are silent.`);
    }
  }
}
