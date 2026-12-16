/**
 * Sends one hand-built trace to an OpenTelemetry collector (Phoenix by
 * default) to check that tracing reaches the UI. No SDK: it encodes the OTLP
 * protobuf itself, so it also shows what a trace is on the wire.
 *
 *   npx tsx scripts/trace_smoke.ts
 *   OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:6006 npx tsx scripts/trace_smoke.ts
 *
 * The trace mirrors one chat request: a root span with retrieval and a model
 * call under it, using the OpenTelemetry gen_ai attribute names.
 */
import { randomBytes } from "crypto";

// ---- Minimal protobuf writer (only the wire types OTLP spans need) --------

function varint(n: number | bigint): number[] {
  let v = BigInt(n);
  const out: number[] = [];
  do {
    let byte = Number(v & BigInt(0x7f));
    v >>= BigInt(7);
    if (v > BigInt(0)) byte |= 0x80;
    out.push(byte);
  } while (v > BigInt(0));
  return out;
}

const tag = (field: number, wire: number) => varint((field << 3) | wire);
const bytesField = (field: number, data: Uint8Array | number[]) => [...tag(field, 2), ...varint(data.length), ...data];
const stringField = (field: number, s: string) => bytesField(field, [...Buffer.from(s, "utf8")]);
const varintField = (field: number, n: number | bigint) => [...tag(field, 0), ...varint(n)];
function fixed64Field(field: number, n: bigint): number[] {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return [...tag(field, 1), ...b];
}
function doubleField(field: number, n: number): number[] {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(n);
  return [...tag(field, 1), ...b];
}

type Attr = string | number | boolean;

/** KeyValue { 1: key, 2: AnyValue { 1: string | 2: bool | 3: int | 4: double } } */
function keyValue(key: string, value: Attr): number[] {
  const any =
    typeof value === "string" ? stringField(1, value)
    : typeof value === "boolean" ? varintField(2, value ? 1 : 0)
    : Number.isInteger(value) ? varintField(3, value)
    : doubleField(4, value);
  return [...stringField(1, key), ...bytesField(2, any)];
}

interface SpanSpec {
  name: string;
  spanId: Buffer;
  parent?: Buffer;
  startMs: number;
  endMs: number;
  attrs: Record<string, Attr>;
  error?: string;
}

const nanos = (ms: number) => BigInt(Math.round(ms)) * BigInt(1000000);

/** Span { 1 trace_id, 2 span_id, 4 parent_span_id, 5 name, 6 kind, 7 start, 8 end, 9 attributes, 15 status } */
function span(traceId: Buffer, s: SpanSpec): number[] {
  const status = s.error ? [...varintField(3, 2), ...stringField(2, s.error)] : varintField(3, 1);
  return [
    ...bytesField(1, traceId),
    ...bytesField(2, s.spanId),
    ...(s.parent ? bytesField(4, s.parent) : []),
    ...stringField(5, s.name),
    ...varintField(6, 1), // SPAN_KIND_INTERNAL
    ...fixed64Field(7, nanos(s.startMs)),
    ...fixed64Field(8, nanos(s.endMs)),
    ...Object.entries(s.attrs).flatMap(([k, v]) => bytesField(9, keyValue(k, v))),
    ...bytesField(15, status),
  ];
}

/** ExportTraceServiceRequest { 1: ResourceSpans { 1: Resource, 2: ScopeSpans { 1: scope, 2: spans } } } */
export function encodeTrace(serviceName: string, traceId: Buffer, spans: SpanSpec[]): Uint8Array {
  // ResourceSpans.resource (1) → Resource.attributes (1) → KeyValue
  const resource = bytesField(1, bytesField(1, keyValue("service.name", serviceName)));
  const scope = bytesField(1, stringField(1, "digital-me.trace-smoke"));
  const scopeSpans = bytesField(2, [...scope, ...spans.flatMap((s) => bytesField(2, span(traceId, s)))]);
  return new Uint8Array(bytesField(1, [...resource, ...scopeSpans]));
}

// ---- One sample chat request ----------------------------------------------

async function main() {
  const endpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:6006").replace(/\/$/, "");
  const traceId = randomBytes(16);
  const ids = { root: randomBytes(8), rewrite: randomBytes(8), retrieval: randomBytes(8), generate: randomBytes(8), grounding: randomBytes(8) };
  const t0 = Date.now() - 5_000;

  const spans: SpanSpec[] = [
    {
      name: "chat.request", spanId: ids.root, startMs: t0, endMs: t0 + 4_100,
      attrs: { "chat.mode": "default", "chat.path": "workflow", "input.value": "Where do you work right now?", "openinference.span.kind": "CHAIN" },
    },
    {
      name: "chat.rewrite", spanId: ids.rewrite, parent: ids.root, startMs: t0 + 5, endMs: t0 + 350,
      attrs: { "gen_ai.request.model": "openai/gpt-oss-20b", "output.value": "Where does Rohit work right now?", "openinference.span.kind": "LLM" },
    },
    {
      name: "retrieval.search", spanId: ids.retrieval, parent: ids.root, startMs: t0 + 360, endMs: t0 + 370,
      attrs: { "retrieval.category": "static", "retrieval.k": 10, "retrieval.kept_ids": "c1,c2,c3", "retrieval.top_score": 0.82, "openinference.span.kind": "RETRIEVER" },
    },
    {
      name: "gen_ai.chat", spanId: ids.generate, parent: ids.root, startMs: t0 + 380, endMs: t0 + 900,
      attrs: {
        "gen_ai.operation.name": "chat", "gen_ai.request.model": "openai/gpt-oss-120b", "gen_ai.response.model": "openai/gpt-oss-120b",
        "gen_ai.request.temperature": 0.2, "gen_ai.usage.input_tokens": 4209, "gen_ai.usage.output_tokens": 38,
        "prompt.version": "core@v5", "openinference.span.kind": "LLM",
      },
    },
    {
      name: "grounding.check", spanId: ids.grounding, parent: ids.root, startMs: t0 + 910, endMs: t0 + 4_090,
      attrs: { "grounding.verdict": "SAFE", "gen_ai.request.model": "qwen/qwen3.8-27b", "llm.retries": 1, "openinference.span.kind": "EVALUATOR" },
    },
  ];

  const body = encodeTrace("digital-me", traceId, spans);
  const res = await fetch(`${endpoint}/v1/traces`, {
    method: "POST",
    headers: { "Content-Type": "application/x-protobuf" },
    body: Buffer.from(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Collector answered HTTP ${res.status}: ${text.slice(0, 200)}`);
  console.log(`Sent ${spans.length} spans (${body.length} bytes) as trace ${traceId.toString("hex")} → ${endpoint}/v1/traces`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
