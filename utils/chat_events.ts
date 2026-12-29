/**
 * The chat's event stream: one JSON object per line. The client asks for it
 * with `Accept: application/x-ndjson`; without that header the API still
 * replies with plain text. Safe to import in the browser; the server half is in
 * event_response.ts.
 */

export const EVENT_STREAM_TYPE = "application/x-ndjson";

export interface ChatSource {
  id: string;
  source: string;
  section: string;
}

export type ChatEvent =
  | { type: "status"; text: string }
  | { type: "answer"; text: string; sources: ChatSource[]; traceId?: string; model?: string; idk: boolean }
  | { type: "error"; status: number; error: string };

export const wantsEvents = (accept: string | null) => !!accept?.includes(EVENT_STREAM_TYPE);

/** Client side: calls onEvent for each event, whatever way the bytes were split. */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: ChatEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = (final: boolean) => {
    const lines = buffer.split("\n");
    buffer = final ? "" : lines.pop()!;
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as ChatEvent);
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // stream: true holds back a character split across two chunks.
    buffer += decoder.decode(value, { stream: true });
    flush(false);
  }
  buffer += decoder.decode();
  flush(true);
}
