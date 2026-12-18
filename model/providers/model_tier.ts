/**
 * Two model tiers on Groq. Easy questions (one fact from static memory) go to
 * the small model; multi-step questions, live data, tool use and long
 * conversations go to the large one. An answer from the small model that
 * fails the grounding check is regenerated on the large model.
 *
 * MODEL_ROUTING=off (default: the provider's usual model) | auto | small | large.
 * small and large pin every answer to one tier, for comparing on the eval.
 * GROQ_SMALL_MODEL and GROQ_LARGE_MODEL pick the models.
 */
export type Tier = "small" | "large";
export type RoutingMode = "off" | "auto" | Tier;

export function routingMode(env: Record<string, string | undefined> = process.env): RoutingMode {
  const v = (env.MODEL_ROUTING ?? "off").toLowerCase();
  return v === "auto" || v === "small" || v === "large" ? v : "off";
}

export function tierModel(tier: Tier, env: Record<string, string | undefined> = process.env): string {
  return tier === "small"
    ? env.GROQ_SMALL_MODEL || "openai/gpt-oss-20b"
    : env.GROQ_LARGE_MODEL || "openai/gpt-oss-120b";
}

export interface TierInput {
  category: string;
  multiStep: boolean;
  agent: boolean;
  turns: number;
}

/** The tier for a question, and why. */
export function chooseTier({ category, multiStep, agent, turns }: TierInput, mode: RoutingMode = routingMode()): { tier: Tier; reason: string } {
  if (mode === "small" || mode === "large") return { tier: mode, reason: "pinned" };
  if (agent) return { tier: "large", reason: "tools" };
  if (multiStep) return { tier: "large", reason: "multi-step" };
  if (category === "dynamic") return { tier: "large", reason: "live data" };
  if (turns > 6) return { tier: "large", reason: "long conversation" };
  return { tier: "small", reason: "simple" };
}
