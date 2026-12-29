import { NextRequest } from "next/server";
import { transcribe, transcriptionAvailable } from "@/model/providers/groq/transcribe";
import { getProfile } from "@/utils/workspace";
import { checkLimits, clientIp, limitConfig } from "@/utils/rate_limit";
import { viewerOf } from "@/utils/viewer";
import { logger } from "@/utils/logger";

export const dynamic = "force-dynamic";

// About a minute of browser audio is under 1 MB; the recorder stops at 60 s.
const MAX_BYTES = 4 * 1024 * 1024;

/** Lets the chat hide the microphone when transcription isn't set up. */
export function GET() {
  return Response.json({ available: transcriptionAvailable() });
}

/** POST the recorded audio as the request body; returns { text }. Nothing is stored. */
export async function POST(req: NextRequest) {
  if (!transcriptionAvailable()) return Response.json({ error: "Voice input isn't set up." }, { status: 503 });
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!/^(audio|video)\/(webm|mp4|ogg|mpeg|wav|x-wav|x-m4a)$/.test(type)) {
    return Response.json({ error: "Expected recorded audio." }, { status: 415 });
  }
  if (Number(req.headers.get("content-length")) > MAX_BYTES) return Response.json({ error: "That recording is too long." }, { status: 413 });

  const limits = limitConfig();
  if (limits.enabled && viewerOf(req) !== "owner") {
    // Same allowance as chat messages, so voice isn't a way around it.
    const verdict = await checkLimits(clientIp(req.headers), limits).catch(() => ({ allowed: true as const }));
    if (!verdict.allowed) {
      return Response.json({ error: verdict.message }, { status: 429, headers: { "Retry-After": String(verdict.retryAfterS) } });
    }
  }

  const audio = await req.arrayBuffer();
  if (audio.byteLength > MAX_BYTES) return Response.json({ error: "That recording is too long." }, { status: 413 });
  if (audio.byteLength < 1000) return Response.json({ text: "" });

  const started = Date.now();
  try {
    const text = await transcribe(audio, type, String(getProfile().profile?.name ?? ""), req.signal);
    logger.log(`Voice /transcribe: ${Math.round(audio.byteLength / 1024)} KB in ${Date.now() - started}ms`);
    return Response.json({ text });
  } catch (e) {
    logger.warn(`Voice /transcribe failed: ${String(e).slice(0, 160)}`);
    return Response.json({ error: "I couldn't make that out. Please try again or type it." }, { status: 502 });
  }
}
