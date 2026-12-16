import { getProfile } from "@/utils/workspace";

/**
 * Constructs the verification context for the factual grounding checker by
 * combining profile system metadata, database retrieval context, and live tool execution outputs.
 *
 * @param contextString - The retrieved RAG context from the vector database.
 * @param toolOutputs - The live tool outputs collected during the agent execution loop.
 * @returns The structured context string for verifyGrounding.
 */
export function buildGroundingContext(contextString: string, toolOutputs: string[]): string {
  const meRecord = getProfile() as Record<string, unknown>;
  const systemMeta = meRecord.system && typeof meRecord.system === "object"
    ? `[System Metadata]: The owner uses a ${(meRecord.system as Record<string, string>).device || "Mac"} running ${(meRecord.system as Record<string, string>).os || "macOS"}.\n\n`
    : "";

  // The system prompt embeds the whole profile (me.json), so the model may state any
  // fact from it even when retrieval didn't return that chunk. Without the profile
  // here, the checker flagged true facts (e.g. "works at TCS", "30% less downtime")
  // as hallucinations and the correction loop rewrote correct answers.
  const { system: _system, ...profile } = meRecord;
  void _system;
  const profileFacts = `[Profile]:\n${JSON.stringify(profile)}\n\n`;

  return systemMeta + profileFacts + (toolOutputs.length > 0
    ? `${contextString}\n\nReal-time Tool Outputs:\n${toolOutputs.join("\n")}`
    : contextString);
}
