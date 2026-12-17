/**
 * How many tokens of retrieved chunks each kind of question gets.
 *
 * Context is most of a request's input tokens, so the budget is the main cost
 * lever. Defaults come from the budget eval (eval/budget_eval.ts); override
 * with CONTEXT_BUDGETS="static=1500,dynamic=3000,conversational=1000" or
 * "all=2000". MAX_CONTEXT_TOKENS still sets every route at once.
 */
import type { MemoryCategory } from "./vector_store/types";

export type BudgetRoute = Exclude<MemoryCategory, "system">;

// static: gold-chunk recall within the budget was 0.741 at 1000 tokens, 0.783
// at 2000 and 0.793 (the top-10 ceiling) at 3000+, so 2000 keeps nearly all of
// it with a third less context. dynamic (Strava and GitHub lists) and
// conversational weren't measured on their own and keep the old 3000.
export const DEFAULT_BUDGETS: Record<BudgetRoute, number> = {
  static: 2000,
  dynamic: 3000,
  conversational: 3000,
};

/** Parses "static=1500,all=2000" into per-route numbers. */
export function parseBudgets(spec: string | undefined): Partial<Record<BudgetRoute | "all", number>> {
  const out: Partial<Record<BudgetRoute | "all", number>> = {};
  for (const part of (spec ?? "").split(",")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0 && ["static", "dynamic", "conversational", "all"].includes(k)) {
      out[k as BudgetRoute | "all"] = Math.floor(n);
    }
  }
  return out;
}

/** Read on every request, so an eval can change it between runs. */
export function contextBudget(route: string, env: Record<string, string | undefined> = process.env): number {
  const r = (route in DEFAULT_BUDGETS ? route : "static") as BudgetRoute;
  const spec = parseBudgets(env.CONTEXT_BUDGETS);
  return spec[r] ?? spec.all ?? (Number(env.MAX_CONTEXT_TOKENS) || DEFAULT_BUDGETS[r]);
}

/**
 * Takes ranked items best-first until the budget is used. An item too big for
 * what's left is skipped (a smaller, lower-ranked one may still fit) rather
 * than ending the fill.
 */
export function fillBudget<T>(items: T[], tokensOf: (item: T) => number, budget: number) {
  const kept: T[] = [];
  let used = 0;
  let skipped = 0;
  for (const item of items) {
    const t = tokensOf(item);
    if (used + t > budget) {
      skipped++;
      continue;
    }
    kept.push(item);
    used += t;
  }
  return { kept, used, skipped };
}
