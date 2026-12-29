/** Reading answers aloud with the browser's own voices. Browser-safe: no Node imports. */

/** Text as it should be spoken: links as their label, no markdown marks or bare URLs. */
export function speakable(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/**
 * Sentences, spoken one at a time: the first starts sooner, Stop takes effect
 * at once, and Chrome cuts off single utterances after about 15 seconds.
 */
export function sentences(text: string): string[] {
  return speakable(text)
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=["'(]?[A-Z0-9])/))
    .reduce<string[]>((out, s) => {
      // "Dr. Smith", "e.g. Next" and "J. Doe" aren't sentence ends.
      const last = out[out.length - 1];
      if (last && /\b(?:Dr|Mr|Mrs|Ms|Prof|vs|e\.g|i\.e|etc|[A-Z])\.$/.test(last)) out[out.length - 1] = `${last} ${s.trim()}`;
      else if (s.trim()) out.push(s.trim());
      return out;
    }, []);
}

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

/** Speaks the text; calls onEnd when finished or stopped. */
export function speak(text: string, onEnd?: () => void): void {
  if (!canSpeak()) return onEnd?.();
  window.speechSynthesis.cancel();
  const parts = sentences(text);
  if (!parts.length) return onEnd?.();
  let ended = false;
  const end = () => {
    if (!ended) onEnd?.();
    ended = true;
  };
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    u.lang = navigator.language || "en-US";
    if (i === parts.length - 1) u.onend = end;
    u.onerror = end; // cancel() reports as an error on the current sentence
    window.speechSynthesis.speak(u);
  });
}
