"use client";

import { useEffect, useRef, useState } from "react";
import { IconButton } from "@radix-ui/themes";
import { SpeakerLoudIcon, SpeakerOffIcon, StopIcon } from "@radix-ui/react-icons";
import { viewerHeaders } from "./admin_fetch";
import { canSpeak, speak, stopSpeaking } from "@/utils/speech";

const MAX_MS = 60_000;

function MicIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" aria-hidden>
      <rect x="5.25" y="1.25" width="4.5" height="7.5" rx="2.25" />
      <path d="M3 7a4.5 4.5 0 0 0 9 0M7.5 11.5v2.25" />
    </svg>
  );
}

/** Records a question, has it transcribed and hands back the text. */
export function VoiceInput({ disabled, onText, onError }: { disabled: boolean; onText: (text: string) => void; onError: (message: string) => void }) {
  const [available, setAvailable] = useState(false);
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  const recorder = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    fetch("/api/transcribe")
      .then((r) => r.json())
      .then((d) => setAvailable(!!d.available))
      .catch(() => {});
    return () => recorder.current?.stream.getTracks().forEach((t) => t.stop());
  }, []);

  if (!available) return null;

  const start = async () => {
    stopSpeaking(); // or the microphone hears the twin
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      onError("I can't use the microphone. Allow it in your browser's site settings, or type your question.");
      return;
    }
    const type = ["audio/webm;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32_000 } : undefined);
    const chunks: Blob[] = [];
    const timer = setTimeout(() => rec.state === "recording" && rec.stop(), MAX_MS);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      clearTimeout(timer);
      stream.getTracks().forEach((t) => t.stop());
      setState("working");
      try {
        const blob = new Blob(chunks, { type: rec.mimeType });
        const started = performance.now();
        const res = await fetch("/api/transcribe", { method: "POST", headers: { "Content-Type": rec.mimeType, ...viewerHeaders() }, body: blob });
        const data = await res.json().catch(() => ({}));
        console.info(`[voice] transcribed ${Math.round(blob.size / 1024)} KB in ${Math.round(performance.now() - started)}ms`);
        if (!res.ok) onError(data.error || "Voice input failed. Please type your question.");
        else if (!data.text) onError("I didn't hear anything. Please try again.");
        else onText(data.text);
      } catch {
        onError("Voice input failed. Please type your question.");
      } finally {
        setState("idle");
      }
    };
    recorder.current = rec;
    rec.start();
    setState("recording");
  };

  const recording = state === "recording";
  return (
    <IconButton
      size="2"
      variant={recording ? "solid" : "soft"}
      color={recording ? "red" : "gray"}
      type="button"
      loading={state === "working"}
      disabled={disabled && !recording}
      onClick={() => (recording ? recorder.current?.stop() : void start())}
      aria-label={recording ? "Stop recording and send" : "Ask by voice"}
      title={recording ? "Stop and send" : "Ask by voice. The recording is sent to Groq to be turned into text, and isn't kept here."}
    >
      {recording ? <StopIcon /> : <MicIcon />}
    </IconButton>
  );
}

/** Reads one answer aloud. `auto` starts by itself, for questions asked by voice. */
export function SpeakButton({ text, auto }: { text: string; auto?: boolean }) {
  const [speaking, setSpeaking] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!auto || started.current) return;
    started.current = true;
    queueMicrotask(() => {
      setSpeaking(true);
      speak(text, () => setSpeaking(false));
    });
  }, [auto, text]);

  if (!canSpeak()) return null;
  const toggle = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
    } else {
      setSpeaking(true);
      speak(text, () => setSpeaking(false));
    }
  };
  return (
    <IconButton size="1" variant="ghost" color="gray" type="button" onClick={toggle} aria-label={speaking ? "Stop reading" : "Read aloud"} title={speaking ? "Stop reading" : "Read aloud"}>
      {speaking ? <SpeakerOffIcon /> : <SpeakerLoudIcon />}
    </IconButton>
  );
}
