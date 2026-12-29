import { EVENT_STREAM_TYPE, type ChatEvent, type ChatSource } from "./chat_events";
import { withStatus } from "./status_events";

/** Turns the handler's plain response into the stream's last event. */
async function finalEvent(res: Response, isIdk: (text: string) => boolean): Promise<ChatEvent> {
  const text = await res.text();
  if (!res.ok) {
    let error = "Something went wrong.";
    try {
      error = JSON.parse(text).error || error;
    } catch {
      // Not JSON: keep the general message.
    }
    return { type: "error", status: res.status, error };
  }
  let sources: ChatSource[] = [];
  try {
    sources = JSON.parse(decodeURIComponent(res.headers.get("x-sources") ?? "[]"));
  } catch {
    // An answer without its chips is better than no answer.
  }
  return {
    type: "answer",
    text,
    sources,
    traceId: res.headers.get("x-trace-id") ?? undefined,
    model: res.headers.get("x-model") ?? undefined,
    idk: isIdk(text),
  };
}

/**
 * Runs the handler and streams its progress. A request that is refused before
 * its first step (rate limit, too long, bad mode) keeps its real HTTP status:
 * the stream only opens once there is something to report.
 */
export async function eventResponse(
  run: () => Promise<Response>,
  { isIdk, onCancel }: { isIdk: (text: string) => boolean; onCancel: () => void },
): Promise<Response> {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      open = false;
      onCancel();
    },
  });
  const send = (event: ChatEvent) => {
    if (open) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
  };

  let started!: () => void;
  const firstStep = new Promise<"streaming">((resolve) => (started = () => resolve("streaming")));
  const done = withStatus((text) => {
    send({ type: "status", text });
    started();
  }, run);

  const first = await Promise.race([firstStep, done]);
  if (first !== "streaming") return first;

  void done
    .then((res) => finalEvent(res, isIdk))
    .catch((): ChatEvent => ({ type: "error", status: 500, error: "Something went wrong." }))
    .then((event) => {
      send(event);
      if (open) controller.close();
      open = false;
    });

  return new Response(body, {
    headers: {
      "Content-Type": `${EVENT_STREAM_TYPE}; charset=utf-8`,
      // Steps are useless if a proxy or gzip holds them back.
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
