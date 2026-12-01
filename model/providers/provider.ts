import { withRetry, logRetry, getStatus } from "../../utils/retry";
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
}

export interface LLMProvider {
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse>;

  chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string>;

  healthCheck(): Promise<void>;
}

export const AVAILABLE_PROVIDERS = [
  { id: "claude", name: "Claude (Anthropic)" },
  { id: "groq", name: "Groq (Fast)" },
  { id: "gemini", name: "Gemini (Google)" },
  { id: "ollama", name: "Ollama (Local)" },
];

class FallbackLLMProvider implements LLMProvider {
  private providers: { name: string; getProvider: () => LLMProvider }[];

  constructor(preferredName: string) {
    let claudeInstance: LLMProvider | null = null;
    let groqInstance: LLMProvider | null = null;
    let geminiInstance: LLMProvider | null = null;
    let ollamaInstance: LLMProvider | null = null;

    const allProviders = [
      {
        name: "claude",
        getProvider: () => {
          if (!claudeInstance) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { ClaudeProvider } = require("./claude/client");
            claudeInstance = new ClaudeProvider();
          }
          return claudeInstance as LLMProvider;
        },
      },
      {
        name: "groq",
        getProvider: () => {
          if (!groqInstance) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { GroqProvider } = require("./groq/client");
            groqInstance = new GroqProvider();
          }
          return groqInstance as LLMProvider;
        },
      },
      {
        name: "gemini",
        getProvider: () => {
          if (!geminiInstance) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { GeminiProvider } = require("./gemini/client");
            geminiInstance = new GeminiProvider();
          }
          return geminiInstance as LLMProvider;
        },
      },
      {
        name: "ollama",
        getProvider: () => {
          if (!ollamaInstance) {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { OllamaProvider } = require("./ollama/client");
            ollamaInstance = new OllamaProvider();
          }
          return ollamaInstance as LLMProvider;
        },
      },
    ];

    const preferred = allProviders.find((p) => p.name === preferredName);
    const rest = allProviders.filter((p) => p.name !== preferredName);
    this.providers = preferred ? [preferred, ...rest] : allProviders;
  }

  async chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatResponse> {
    let lastError: unknown = null;
    for (const p of this.providers) {
      try {
        const providerInstance = p.getProvider();
        // Temporary failures (429, 5xx, timeouts) are retried on the same
        // provider first; anything else, or a long retry-after, falls through.
        return await withRetry(() => providerInstance.chat(messages, options), {
          signal: options?.signal,
          onRetry: logRetry(p.name),
        });
      } catch (err) {
        // A cancelled request must not fall through to the next provider:
        // that would start a brand-new paid call nobody is waiting for.
        if (isAbortError(err, options?.signal)) throw err;
        const status = getStatus(err);
        console.warn(
          `LLM fallback: "${p.name}" failed${status ? ` (HTTP ${status})` : ""}: ${
            (err instanceof Error ? err.message : String(err)).slice(0, 160)
          }. Trying next provider...`,
        );
        lastError = err;
      }
    }
    throw new Error(
      `All LLM providers failed for chat. Last error: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
    );
  }

  async *chatStream(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    let success = false;
    let lastError: unknown = null;

    for (const p of this.providers) {
      try {
        const providerInstance = p.getProvider();
        const stream = providerInstance.chatStream(messages, options);
        
        const iterator = stream[Symbol.asyncIterator]();
        const firstResult = await iterator.next();
        
        if (!firstResult.done) {
          yield firstResult.value;
          
          let result = await iterator.next();
          while (!result.done) {
            yield result.value;
            result = await iterator.next();
          }
        }
        success = true;
        break;
      } catch (err) {
        console.warn(
          `LLM provider "${p.name}" chatStream failed: ${
            err instanceof Error ? err.message : String(err)
          }. Trying fallback...`,
        );
        lastError = err;
      }
    }

    if (!success) {
      throw new Error(
        `All LLM providers failed for chatStream. Last error: ${
          lastError instanceof Error ? lastError.message : String(lastError)
        }`,
      );
    }
  }

  async healthCheck(): Promise<void> {
    let healthy = false;
    let lastError: unknown = null;
    for (const p of this.providers) {
      try {
        const providerInstance = p.getProvider();
        await providerInstance.healthCheck();
        healthy = true;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    if (!healthy) {
      throw new Error(
        `No healthy LLM providers found. Last error: ${
          lastError instanceof Error ? lastError.message : String(lastError)
        }`,
      );
    }
  }
}

let _cachedProvider: LLMProvider | null = null;
let _currentProviderName: string | null = null;

export function getLLMProvider(providerName?: string): LLMProvider {
  const provider = (
    providerName ||
    process.env.LLM_PROVIDER ||
    "groq"
  ).toLowerCase();

  // Return cached if it's the same provider
  if (_cachedProvider && _currentProviderName === provider) {
    return _cachedProvider;
  }

  _cachedProvider = new FallbackLLMProvider(provider);
  _currentProviderName = provider;
  return _cachedProvider;
}

