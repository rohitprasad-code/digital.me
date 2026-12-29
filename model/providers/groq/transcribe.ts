import { toFile } from "groq-sdk";
import { getGroqClient } from "./model_selector";

export const transcriptionAvailable = () => !!process.env.GROQ_API_KEY;

const EXT: Record<string, string> = { mp4: "mp4", ogg: "ogg", mpeg: "mp3", wav: "wav", "x-wav": "wav", "x-m4a": "m4a" };

// What Whisper writes for silence: captions it saw often in training. Groq
// reports no_speech_prob as 0 even for pure silence, so the text is all there
// is to go on. None of these is a question worth asking the twin.
const SILENCE = /^(thank you( (so|very) much)?( for watching)?|thanks( for watching)?|you|bye|okay|subtitles by .*|please subscribe.*)$/i;

export function spokenText(text: string): string {
  const words = text.replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
  return !words || SILENCE.test(words) ? "" : text.trim();
}

export async function transcribe(audio: ArrayBuffer, type: string, ownerName: string, signal?: AbortSignal): Promise<string> {
  const ext = EXT[type.split("/")[1]] ?? "webm";
  const res = await getGroqClient().audio.transcriptions.create(
    {
      file: await toFile(audio, `question.${ext}`, { type }),
      model: process.env.GROQ_TRANSCRIBE_MODEL || "whisper-large-v3-turbo",
      temperature: 0,
      // Spelling hints: names are what speech recognition gets wrong most.
      prompt: `A question for ${ownerName || "someone"}'s AI twin about work, projects, GitHub repos or Strava activities.`,
    },
    { signal, timeout: 20_000 },
  );
  return spokenText(res.text);
}
