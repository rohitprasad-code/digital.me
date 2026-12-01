import { createModelSelector } from "../model_selector";

const LIST_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000";

interface GeminiModel {
  name: string; // "models/gemini-2.5-flash"
  supportedGenerationMethods?: string[];
}

export function stableFlashVersion(id: string): number[] | null {
  const match = /^gemini-(\d+(?:\.\d+)*)-flash$/.exec(id);
  return match ? match[1].split(".").map(Number) : null;
}

function versionScore(version: number[]): number {
  return version.reduce((acc, part, i) => acc + part * 1000 ** (2 - i), 0);
}

export const geminiModelSelector = createModelSelector({
  provider: "gemini",
  envVars: ["GEMINI_CHAT_MODEL", "GEMINI_MODEL"],
  fallback: "gemini-2.5-flash",
  async listModels() {
    const res = await fetch(LIST_URL, {
      headers: { "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" },
    });
    if (!res.ok) {
      throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    }
    const { models = [] } = (await res.json()) as { models?: GeminiModel[] };
    return models
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
      .map((m) => {
        const id = m.name.replace(/^models\//, "");
        const version = stableFlashVersion(id);
        return version
          ? { id, score: versionScore(version) }
          : { id, eligible: false };
      });
  },
});

export const resolveGeminiModel = (requested?: string) =>
  geminiModelSelector.resolve(requested);
