import { runWithFallback, type ProviderEntry } from "./fallback";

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

/**
 * Vectors from two embedding models live in different spaces: comparing them
 * gives near-random similarity, and since many models output 768 dims nothing
 * errors. So embeddings never fall back to another provider. A failed call
 * fails, and the row or query is retried later with the same model.
 */
class SingleEmbeddingProvider implements EmbeddingProvider {
  constructor(private entry: ProviderEntry<EmbeddingProvider>) {}

  embed(text: string): Promise<number[]> {
    return runWithFallback([this.entry], (p) => p.embed(text), { kind: "embed" });
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    return runWithFallback(
      [this.entry],
      (p) => (p.embedBatch ? p.embedBatch(texts) : Promise.all(texts.map((t) => p.embed(t)))),
      { kind: "embed" },
    );
  }
}

const MODEL_ENV: Record<string, [string, string]> = {
  gemini: ["GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"],
  ollama: ["OLLAMA_EMBEDDING_MODEL", "nomic-embed-text"],
  groq: ["GROQ_EMBEDDING_MODEL", "nomic-embed-text-v1_5"],
};

function configuredProvider(): string {
  return (process.env.EMBEDDING_PROVIDER || process.env.LLM_PROVIDER || "groq").toLowerCase();
}

/**
 * "provider:model" of the configured embedder, stored on every row as
 * `_embeddedBy`. Rows with a different value must be re-embedded before they
 * can be searched against this model's query vectors.
 */
export function embeddingModelId(): string {
  const provider = configuredProvider();
  const [envName, fallback] = MODEL_ENV[provider] ?? ["", "default"];
  return `${provider}:${(envName && process.env[envName]) || fallback}`;
}

let _cachedEmbeddingProvider: EmbeddingProvider | null = null;

export function getEmbeddingProvider(): EmbeddingProvider {
  if (_cachedEmbeddingProvider) return _cachedEmbeddingProvider;

  const provider = configuredProvider();
  const entry = ENTRIES.find((e) => e.name === provider);
  if (!entry) throw new Error(`Unknown EMBEDDING_PROVIDER "${provider}"`);
  _cachedEmbeddingProvider = new SingleEmbeddingProvider(entry);
  return _cachedEmbeddingProvider;
}


// Recent query embeddings, so the answer cache and retrieval embed a question
// once between them. Keyed by model, so switching embedders never mixes spaces.
const queryEmbeddings = new Map<string, Promise<number[]>>();
const QUERY_CACHE_SIZE = 200;

export function embedQuery(text: string): Promise<number[]> {
  const key = `${embeddingModelId()}\u0000${text}`;
  const hit = queryEmbeddings.get(key);
  if (hit) {
    queryEmbeddings.delete(key);
    queryEmbeddings.set(key, hit);
    return hit;
  }
  const p = getEmbeddingProvider().embed(text);
  p.catch(() => queryEmbeddings.delete(key));
  queryEmbeddings.set(key, p);
  if (queryEmbeddings.size > QUERY_CACHE_SIZE) queryEmbeddings.delete(queryEmbeddings.keys().next().value!);
  return p;
}
