import { runWithFallback, preferFirst, type ProviderEntry } from "./fallback";

export interface EmbeddingProvider {
  embed(text: string): Promise<number[]>;
  embedBatch?(texts: string[]): Promise<number[][]>;
}

/* eslint-disable @typescript-eslint/no-require-imports */
const LOADERS: { name: string; load: () => EmbeddingProvider }[] = [
  { name: "groq", load: () => new (require("./groq/client").GroqEmbeddingProvider)() },
  { name: "gemini", load: () => new (require("./gemini/client").GeminiEmbeddingProvider)() },
  { name: "ollama", load: () => new (require("./ollama/client").OllamaEmbeddingProvider)() },
];
/* eslint-enable @typescript-eslint/no-require-imports */

const _instances = new Map<string, EmbeddingProvider>();
const ENTRIES: ProviderEntry<EmbeddingProvider>[] = LOADERS.map(({ name, load }) => ({
  name,
  get: () => {
    let instance = _instances.get(name);
    if (!instance) {
      instance = load();
      _instances.set(name, instance);
    }
    return instance;
  },
}));

class FallbackEmbeddingProvider implements EmbeddingProvider {
  private providers: ProviderEntry<EmbeddingProvider>[];

  constructor(preferred: string) {
    this.providers = preferFirst(ENTRIES, preferred);
  }

  embed(text: string): Promise<number[]> {
    return runWithFallback(this.providers, (p) => p.embed(text), { kind: "embed" });
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    return runWithFallback(
      this.providers,
      (p) => (p.embedBatch ? p.embedBatch(texts) : Promise.all(texts.map((t) => p.embed(t)))),
      { kind: "embed" },
    );
  }
}

let _cachedEmbeddingProvider: EmbeddingProvider | null = null;

export function getEmbeddingProvider(): EmbeddingProvider {
  if (_cachedEmbeddingProvider) return _cachedEmbeddingProvider;

  const provider = (
    process.env.EMBEDDING_PROVIDER ||
    process.env.LLM_PROVIDER ||
    "groq"
  ).toLowerCase();
  _cachedEmbeddingProvider = new FallbackEmbeddingProvider(provider);
  return _cachedEmbeddingProvider;
}

