/**
 * Per-request counters filled in by code deep in the call stack (providers,
 * the grounding check) without passing an object around: total tokens, how
 * many model calls, and the grounding verdicts. Works with tracing on or off.
 */
import { AsyncLocalStorage } from "async_hooks";

export interface RequestStats {
  inputTokens: number;
  outputTokens: number;
  llmCalls: number;
  /** Grounding verdicts in order; the first is the verdict on the first answer. */
  grounding: ("SAFE" | "UNSAFE" | "UNCHECKED")[];
}

const storage = new AsyncLocalStorage<RequestStats>();

export function withRequestStats<T>(fn: (stats: RequestStats) => Promise<T>): Promise<T> {
  const stats: RequestStats = { inputTokens: 0, outputTokens: 0, llmCalls: 0, grounding: [] };
  return storage.run(stats, () => fn(stats));
}

export function addUsage(usage?: { input?: number; output?: number }): void {
  const stats = storage.getStore();
  if (!stats) return;
  stats.llmCalls++;
  stats.inputTokens += usage?.input ?? 0;
  stats.outputTokens += usage?.output ?? 0;
}

export function noteGrounding(verdict: "SAFE" | "UNSAFE" | "UNCHECKED"): void {
  storage.getStore()?.grounding.push(verdict);
}
