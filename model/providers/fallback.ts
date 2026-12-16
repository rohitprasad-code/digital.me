import { AsyncLocalStorage } from "node:async_hooks";
import { getStatus } from "../../utils/retry";

export interface ModelUsed {
  provider: string;
  model?: string;
}

const usage = new AsyncLocalStorage<{ last?: ModelUsed }>();

export function recordModelUsed(provider: string, model?: string): void {
  const store = usage.getStore();
  if (store) store.last = { provider, model };
}

export async function trackModelUsed<R>(fn: () => Promise<R>): Promise<{ result: R; used?: ModelUsed }> {
  const store: { last?: ModelUsed } = {};
  const result = await usage.run(store, fn);
  return { result, used: store.last };
}

export function describeModelUsed(used?: ModelUsed): string {
  if (!used) return "unknown";
  return used.model ? `${used.provider}/${used.model}` : used.provider;
}

export interface ProviderEntry<T> {
  name: string;
  get: () => T;
}

export interface FallbackOptions {
  kind: string;
  signal?: AbortSignal;
  isAbort?: (err: unknown) => boolean;
}

const COOLDOWN_MS = 5 * 60 * 1000;
const cooldownUntil = new Map<string, number>();

export function isPersistentFailure(err: unknown): boolean {
  const status = getStatus(err);
  if (status === 401 || status === 402 || status === 403 || status === 404) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  // A rate limit that says when to retry is temporary. Groq's per-minute 429
  // ends with an upgrade link to its billing page, which used to read as "out
  // of credit" and benched Groq for 5 minutes, leaving only slow local Ollama.
  if (status === 429 && /try again in/i.test(message)) return false;
  return (
    (status === 400 || status === 429) &&
    /credit balance|billing|exceeded your current quota/i.test(message)
  );
}

export function isCoolingDown(kind: string, name: string, now = Date.now()): boolean {
  return (cooldownUntil.get(`${kind}:${name}`) ?? 0) > now;
}

export function resetCooldowns(): void {
  cooldownUntil.clear();
}

function describe(err: unknown): string {
  const status = getStatus(err);
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 160);
  return `${status ? `(HTTP ${status}) ` : ""}${message}`;
}

function ordered<T>(kind: string, providers: ProviderEntry<T>[]): ProviderEntry<T>[] {
  const ready = providers.filter((p) => !isCoolingDown(kind, p.name));
  return ready.length > 0 ? ready : providers;
}

function recordFailure(kind: string, name: string, err: unknown): void {
  const persistent = isPersistentFailure(err);
  if (persistent) cooldownUntil.set(`${kind}:${name}`, Date.now() + COOLDOWN_MS);
  console.warn(
    `LLM fallback: ${kind} "${name}" failed ${describe(err)}.${
      persistent ? ` Skipping it for ${COOLDOWN_MS / 60000} min.` : ""
    } Trying next provider...`,
  );
}

function allFailed(kind: string, lastError: unknown): Error {
  return new Error(`All LLM providers failed for ${kind}. Last error: ${describe(lastError)}`);
}

export async function runWithFallback<T, R>(
  providers: ProviderEntry<T>[],
  call: (provider: T, name: string) => Promise<R>,
  options: FallbackOptions,
): Promise<R> {
  let lastError: unknown = new Error("no providers configured");
  for (const p of ordered(options.kind, providers)) {
    try {
      const result = await call(p.get(), p.name);
      cooldownUntil.delete(`${options.kind}:${p.name}`);
      const model = (result as { model?: unknown } | null)?.model;
      recordModelUsed(p.name, typeof model === "string" ? model : undefined);
      return result;
    } catch (err) {
      if (options.isAbort?.(err)) throw err;
      recordFailure(options.kind, p.name, err);
      lastError = err;
    }
  }
  throw allFailed(options.kind, lastError);
}

export async function* streamWithFallback<T>(
  providers: ProviderEntry<T>[],
  open: (provider: T, name: string) => AsyncIterable<string>,
  options: FallbackOptions,
): AsyncIterable<string> {
  let lastError: unknown = new Error("no providers configured");
  for (const p of ordered(options.kind, providers)) {
    const iterator = open(p.get(), p.name)[Symbol.asyncIterator]();
    let first: IteratorResult<string>;
    try {
      first = await iterator.next();
    } catch (err) {
      if (options.isAbort?.(err)) throw err;
      recordFailure(options.kind, p.name, err);
      lastError = err;
      continue;
    }
    cooldownUntil.delete(`${options.kind}:${p.name}`);
    recordModelUsed(p.name);
    if (!first.done) yield first.value;
    for (let r = await iterator.next(); !r.done; r = await iterator.next()) {
      yield r.value;
    }
    return;
  }
  throw allFailed(options.kind, lastError);
}

export function preferFirst<T>(
  providers: ProviderEntry<T>[],
  preferred: string,
): ProviderEntry<T>[] {
  const first = providers.find((p) => p.name === preferred);
  return first ? [first, ...providers.filter((p) => p !== first)] : providers;
}
