/**
 * Encodes spans as an OTLP ExportTraceServiceRequest (protobuf), the format
 * Phoenix, Langfuse and any OpenTelemetry collector accept on /v1/traces.
 * Hand-written so tracing needs no SDK: only the wire types spans use.
 */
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

export type Attr = string | number | boolean;

/** KeyValue { 1: key, 2: AnyValue { 1: string | 2: bool | 3: int | 4: double } } */
function keyValue(key: string, value: Attr): number[] {
  const any =
    typeof value === "string" ? stringField(1, value)
    : typeof value === "boolean" ? varintField(2, value ? 1 : 0)
    : Number.isInteger(value) ? varintField(3, value)
    : doubleField(4, value);
  return [...stringField(1, key), ...bytesField(2, any)];
}

export interface SpanSpec {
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
