/**
 * Guards for the tool call loop: step limit, per-tool timeout, total time
 * budget and repeated-call detection.
 */

export interface LoopLimits {
  maxSteps: number;
  toolTimeoutMs: number;
  budgetMs: number;
}

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function loopLimits(): LoopLimits {
  return {
    maxSteps: envInt("AGENT_MAX_STEPS", 5),
    toolTimeoutMs: envInt("AGENT_TOOL_TIMEOUT_MS", 10_000),
    budgetMs: envInt("AGENT_BUDGET_MS", 30_000),
  };
}

export type StopReason = "answer" | "max_steps" | "budget" | "repeat";

/** Rejects after `ms`, and clears its timer once the promise settles. */
export function withTimeout<T>(promise: Promise<T>, ms: number, label = "Tool execution"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Same JSON for the same arguments, whatever the key order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function callKey(name: string, args: unknown): string {
  return `${name}:${stableStringify(args ?? {})}`;
}

/** Tracks the wall-clock budget for one loop run. */
export class Budget {
  private readonly deadline: number;
  constructor(ms: number, private readonly now: () => number = Date.now) {
    this.deadline = now() + ms;
  }
  remaining(): number {
    return Math.max(0, this.deadline - this.now());
  }
  spent(): boolean {
    return this.remaining() === 0;
  }
}

/** Turns anything thrown into a tool result the model can read. */
export function errorResult(error: unknown): { error: string } {
  return { error: error instanceof Error ? error.message : String(error) };
}

/** How many tool calls from one turn may run at once; 1 runs them in order. */
export function toolConcurrency(): number {
  return envInt("AGENT_TOOL_CONCURRENCY", 5);
}

/**
 * Runs tasks at most `limit` at a time and reports each one's outcome, like
 * Promise.allSettled: one failure never rejects the batch or hides the others.
 * Results keep the order of `tasks`.
 */
export async function runSettled<T>(
  tasks: (() => Promise<T>)[],
  limit: number,
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await tasks[i]() };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker);
  await Promise.all(workers);
  return results;
}
