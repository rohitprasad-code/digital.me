import { describe, it, expect } from "vitest";
import { sentences, speakable } from "../utils/speech";
import { spokenText } from "../model/providers/groq/transcribe";

describe("speech text", () => {
  it("drops markdown and web addresses", () => {
    expect(speakable("See **my** [GitHub](https://github.com/x) or https://a.dev/b_c")).toBe("See my GitHub or link");
  });
  it("splits sentences but not abbreviations or numbers", () => {
    expect(sentences("I ran 5.01 km on 9 Dec. It took 30 minutes! Dr. Rao joined.\n- Then I slept")).toEqual([
      "I ran 5.01 km on 9 Dec.", "It took 30 minutes!", "Dr. Rao joined.", "Then I slept",
    ]);
  });
});

describe("spokenText", () => {
  it("drops what Whisper invents for silence, keeps questions", () => {
    for (const t of [" .", "Thank you.", "Thanks for watching!", ""]) expect(spokenText(t)).toBe("");
    expect(spokenText(" Thank you, where do you work?")).toBe("Thank you, where do you work?");
  });
});
