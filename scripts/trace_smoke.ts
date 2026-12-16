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

import { encodeTrace, type SpanSpec } from "../utils/tracing/otlp";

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
