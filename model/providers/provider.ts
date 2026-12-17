import { withRetry, logRetry } from "../../utils/retry";
import { withSpan } from "../../utils/tracing";
import { addUsage } from "../../utils/request_stats";
import {
  runWithFallback,
  streamWithFallback,
  preferFirst,
  type ProviderEntry,
} from "./fallback";
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  model?: string;
  stream?: boolean;
  format?: string;
  /** 0 = always the most likely token. Defaults to DEFAULT_TEMPERATURE. */
  temperature?: number;
  /** Cancels the request when the client disconnects (e.g. the user pressed Stop). */
  signal?: AbortSignal;
}

/** True when an error came from cancelling a request, not from the provider failing. */
export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  // When we own the signal, it is the only reliable answer: SDKs word their
  // abort errors differently, and a timeout message may also say "aborted".
  if (signal) return signal.aborted;
  return err instanceof Error && err.name === "AbortError";
}

export const DEFAULT_TEMPERATURE = process.env.LLM_TEMPERATURE
  ? Number(process.env.LLM_TEMPERATURE)
  : 0.2;

export interface ChatResponse {
  content: string;
  model?: string;
  /** Token counts reported by the provider, when it reports them. */
  usage?: { input?: number; output?: number };
}

export interface LLMProvider {
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse>;

  chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string>;

  healthCheck(): Promise<void>;
}

/* eslint-disable @typescript-eslint/no-require-imports */
const REGISTRY: { id: string; name: string; load: () => LLMProvider }[] = [
  { id: "claude", name: "Claude (Anthropic)", load: () => new (require("./claude/client").ClaudeProvider)() },
  { id: "groq", name: "Groq (Fast)", load: () => new (require("./groq/client").GroqProvider)() },
  { id: "gemini", name: "Gemini (Google)", load: () => new (require("./gemini/client").GeminiProvider)() },
  { id: "ollama", name: "Ollama (Local)", load: () => new (require("./ollama/client").OllamaProvider)() },
];
/* eslint-enable @typescript-eslint/no-require-imports */

export const AVAILABLE_PROVIDERS = REGISTRY.map(({ id, name }) => ({ id, name }));

const _instances = new Map<string, LLMProvider>();

export function getSingleProvider(id: string): LLMProvider {
  let instance = _instances.get(id);
  if (!instance) {
    const entry = REGISTRY.find((p) => p.id === id);
    if (!entry) throw new Error(`Unknown LLM provider "${id}"`);
    instance = entry.load();
    _instances.set(id, instance);
  }
  return instance;
}

const HEALTH_TTL = 60 * 1000;
const _health = new Map<string, { at: number; result: Promise<void> }>();

export function checkProviderHealth(id: string): Promise<void> {
  const cached = _health.get(id);
  if (cached && Date.now() - cached.at < HEALTH_TTL) return cached.result;
  const result = getSingleProvider(id).healthCheck();
  result.catch(() => {}); // a cached rejection must not count as unhandled
  _health.set(id, { at: Date.now(), result });
  return result;
}

const ENTRIES: ProviderEntry<LLMProvider>[] = REGISTRY.map(({ id }) => ({
  name: id,
  get: () => getSingleProvider(id),
}));

/**
 * A model name belongs to the preferred provider ("openai/gpt-oss-20b" is a
 * Groq id). Sent to Gemini or Ollama it only fails with 404, so backups get
 * their own default model instead.
 */
export function optionsForProvider(preferred: string, name: string, options?: ChatOptions): ChatOptions | undefined {
  if (!options?.model || name === preferred) return options;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { model, ...rest } = options;
  return rest;
}

class FallbackLLMProvider implements LLMProvider {
  private providers: ProviderEntry<LLMProvider>[];

  /** `only`: use just the preferred provider (LLM_FALLBACK=off), still with usage, spans and model tracking. */
  constructor(private preferred: string, only = false) {
    const ordered = preferFirst(ENTRIES, preferred);
    this.providers = only ? ordered.filter((e) => e.name === preferred) : ordered;
  }

  private optionsFor(name: string, options?: ChatOptions): ChatOptions | undefined {
    return optionsForProvider(this.preferred, name, options);
  }

  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse> {
    return runWithFallback(
      this.providers,
      (p, name) => {
        const opts = this.optionsFor(name, options);
        // One span per provider attempt, so a fallback shows as a failed
        // sibling followed by the provider that answered.
        return withSpan(
          "gen_ai.chat",
          {
            "openinference.span.kind": "LLM",
            "gen_ai.operation.name": "chat",
            "gen_ai.system": name,
            "gen_ai.request.model": opts?.model ?? "default",
            "gen_ai.request.temperature": opts?.temperature,
            "input.value": messages[messages.length - 1]?.content,
          },
          async (span) => {
            let retries = 0;
            const log = logRetry(name);
            const res = await withRetry(() => p.chat(messages, opts), {
              signal: options?.signal,
              onRetry: (...args: Parameters<typeof log>) => {
                retries++;
                span.set({ "llm.retries": retries });
                log(...args);
              },
            });
            addUsage(res.usage);
            span.set({
              "gen_ai.response.model": res.model,
              "gen_ai.usage.input_tokens": res.usage?.input,
              "gen_ai.usage.output_tokens": res.usage?.output,
              "llm.token_count.prompt": res.usage?.input,
              "llm.token_count.completion": res.usage?.output,
              "output.value": res.content,
            });
            return res;
          },
        );
      },
      { kind: "chat", signal: options?.signal, isAbort: (e) => isAbortError(e, options?.signal) },
    );
  }

  chatStream(messages: ChatMessage[], options?: ChatOptions): AsyncIterable<string> {
    return streamWithFallback(this.providers, (p, name) => p.chatStream(messages, this.optionsFor(name, options)), {
      kind: "chat",
      signal: options?.signal,
      isAbort: (e) => isAbortError(e, options?.signal),
    });
  }

  async healthCheck(): Promise<void> {
    await runWithFallback(this.providers, (_p, name) => checkProviderHealth(name), {
      kind: "chat",
    });
  }
}

const _fallbacks = new Map<string, LLMProvider>();

/**
 * LLM_FALLBACK=off pins every call to the preferred provider. Evals need this:
 * a silent fallback can make the answering model the same as the judge.
 */
export function fallbackDisabled(env: Record<string, string | undefined> = process.env): boolean {
  return ["off", "false", "0", "no"].includes((env.LLM_FALLBACK ?? "").toLowerCase());
}

export function getLLMProvider(providerName?: string): LLMProvider {
  const preferred = (providerName || process.env.LLM_PROVIDER || "groq").toLowerCase();
  // With fallback off the chain holds one provider, but the call still goes
  // through the wrapper that records tokens, the model used and a span.
  const only = fallbackDisabled();
  const key = `${preferred}${only ? ":only" : ""}`;
  let provider = _fallbacks.get(key);
  if (!provider) {
    provider = new FallbackLLMProvider(preferred, only);
    _fallbacks.set(key, provider);
  }
  return provider;
}
