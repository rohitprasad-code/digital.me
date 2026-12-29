/**
 * Prompt experiments. PROMPT_VARIANT="direct:10" gives 10% of visitors the
 * "direct" variant; "direct" alone means 100%, unset or "off" means none.
 * To roll back, unset it and restart. To adopt a variant, fold its text into
 * the main prompt and raise PROMPT_VERSION.
 */
import { createHash } from "node:crypto";

/** Text added at the end of the system prompt, so the shared beginning stays cacheable. */
export const VARIANTS: Record<string, string> = {
  direct:
    "## Answer shape\nPut the answer itself in the first sentence, with no lead-in. Add at most two short sentences of detail, only if they help the person asking.",
};

export interface Rollout {
  name: string;
  percent: number;
}

export function parseRollout(value: string | undefined): Rollout | null {
  const [name, pct] = (value ?? "").trim().split(":");
  if (!name || name === "off") return null;
  if (!Object.hasOwn(VARIANTS, name)) {
    console.warn(`PROMPT_VARIANT "${name}" is unknown; using the main prompt.`);
    return null;
  }
  const percent = pct === undefined ? 100 : Number(pct);
  if (!Number.isFinite(percent) || percent <= 0) return null;
  return { name, percent: Math.min(100, percent) };
}

/** 0–99.99, fixed for the same visitor and experiment, so nobody's twin changes voice mid-chat. */
export function bucketOf(visitor: string, experiment: string): number {
  return (createHash("sha256").update(`${experiment}\u0000${visitor}`).digest().readUInt32BE(0) % 10_000) / 100;
}

/** The variant this visitor gets, or null for the main prompt. */
export function pickVariant(visitor: string, env: string | undefined = process.env.PROMPT_VARIANT): string | null {
  const rollout = parseRollout(env);
  return rollout && bucketOf(visitor, rollout.name) < rollout.percent ? rollout.name : null;
}
