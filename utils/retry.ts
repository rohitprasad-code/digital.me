/**
 * Retries a call that failed for a temporary reason (rate limit, server
 * error, timeout) with exponential backoff and jitter.
 *
 * Why not let the SDK do it: the Groq SDK silently retried 429s and slept for
 * the server's `retry-after` (31 s in one probe), so a chat answer stalled with
 * nothing in the logs. Here every retry is logged, waits are capped, and a
 * long `retry-after` makes us give up at once so the caller can fall back to
 * another provider instead of making the user wait.
 */

export interface RetryOptions {
  /** Extra attempts after the first one. */
  retries?: number;
  /** Base delay in ms; attempt n waits about base * 2^n. */
  base?: number;
  /** Never wait longer than this between attempts (ms). */
  cap?: number;
  /** If the server asks us to wait longer than this, give up instead (ms). */
  maxRetryAfter?: number;
  signal?: AbortSignal;
  /** Called before each wait, for logging. */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  /** Injected in tests so they don't actually sleep. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

const DEFAULTS = { retries: 3, base: 300, cap: 4000, maxRetryAfter: 5000 };

/** HTTP status of an SDK or fetch error, if it carries one. */
export function getStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { status?: unknown; response?: { status?: unknown } };
  const status = e.status ?? e.response?.status;
  return typeof status === "number" ? status : undefined;
}

/** Seconds the server asked us to wait (Retry-After header), in ms. */
export function getRetryAfterMs(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const headers = (err as { headers?: unknown }).headers;
  let value: string | null | undefined;
  if (headers && typeof (headers as Headers).get === "function") {
    value = (headers as Headers).get("retry-after");
  } else if (headers && typeof headers === "object") {
    value = (headers as Record<string, string | undefined>)["retry-after"];
  }
  const seconds = value != null ? Number(value) : NaN;
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

/**
 * Worth retrying: rate limits (429), server errors (5xx) and timeouts or
 * dropped connections. Not worth it: 400/401/403/404 and other client errors,
 * because the same request will fail the same way, and cancellations.
 */
export function isRetryableError(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") return false;
  const status = getStatus(err);
  if (status !== undefined) return status === 429 || status === 408 || status >= 500;
  if (!(err instanceof Error)) return false;
  const text = `${err.name} ${err.message} ${(err as { code?: string }).code ?? ""}`;
  return /timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up|Connection error/i.test(
    text,
  );
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Delay before retry number `attempt` (0-based): half of the exponential
 * step is fixed, the other half random ("equal jitter"). The random part
 * spreads out clients that failed at the same moment, so they don't all
 * retry together and trip the rate limit again.
 */
export function backoffDelay(attempt: number, base: number, cap: number, random = Math.random): number {
  const step = Math.min(cap, base * 2 ** attempt);
  return Math.round(step / 2 + random() * (step / 2));
}

export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { retries, base, cap, maxRetryAfter } = { ...DEFAULTS, ...options };
  const sleep = options.sleep ?? abortableSleep;
  const random = options.random ?? Math.random;

  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    try {
      return await fn();
    } catch (error) {
      if (options.signal?.aborted || attempt >= retries || !isRetryableError(error)) throw error;

      const retryAfter = getRetryAfterMs(error);
      // e.g. Groq's daily token limit answers "retry in 9m41s": waiting is
      // pointless, so fail now and let the caller try another provider.
      if (retryAfter !== undefined && retryAfter > maxRetryAfter) throw error;

      const delayMs = Math.max(retryAfter ?? 0, backoffDelay(attempt, base, cap, random));
      options.onRetry?.({ attempt: attempt + 1, delayMs, error });
      await sleep(delayMs, options.signal);
    }
  }
}

/** Standard onRetry logger: "Retry 1/3 for groq in 412ms after HTTP 429". */
export function logRetry(label: string, retries = DEFAULTS.retries) {
  return ({ attempt, delayMs, error }: { attempt: number; delayMs: number; error: unknown }) => {
    const status = getStatus(error);
    const reason = status ? `HTTP ${status}` : error instanceof Error ? error.message.slice(0, 80) : String(error);
    console.warn(`LLM retry ${attempt}/${retries} for ${label} in ${delayMs}ms after ${reason}`);
  };
}

/**
 * One-line summary of an error for logs. Printing the raw SDK error dumps
 * every response header, including Cloudflare cookies.
 */
export function describeError(err: unknown): string {
  const status = getStatus(err);
  const message = err instanceof Error ? err.message : String(err);
  return `${status ? `HTTP ${status}: ` : ""}${message.slice(0, 200)}`;
}
