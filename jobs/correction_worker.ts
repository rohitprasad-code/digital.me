import { VectorStore } from "../memory/vector_store";
import { getLLMProvider } from "../model/providers/provider";
import { EmbeddingPipeline } from "./embedding_pipeline";
import { log } from "../utils/logger";

export async function runCorrectionLoop() {
  log.info("Starting Hallucination Self-Correction Loop...");
  const vectorStore = new VectorStore();
  await vectorStore.load();

  const logs = await vectorStore.getHallucinations();
  const uncorrected = logs.filter(
    (log) => !log.isSafe && !log.corrected && !log.proposedCorrection,
  );

  if (uncorrected.length === 0) {
    log.info("No uncorrected hallucination logs found.");
    return { count: 0 };
  }

  log.info(`Found ${uncorrected.length} uncorrected hallucination logs. Processing...`);
  const llm = getLLMProvider();
  let processedCount = 0;

  for (const item of uncorrected) {
    try {
      log.info(`Generating correction for log ID: ${item.id}...`);

      const prompt = `You are a factual correction assistant. Your task is to write a concise, one-paragraph grounding statement to correct a mistake.
      
Here is the context:
- User Query: "${item.query}"
- Hallucinated Output: "${item.response}"
- Fact Check Error Details: "${item.feedback}"

Based on the Fact Check Error Details, write a correct factual statement (1-3 sentences) that establishes the ground truth. This statement will be added as a permanent grounding document to the digital twin's memory, ensuring that future queries about this topic are answered correctly. Do not include any meta-commentary, intros, or outs. Just state the facts.`;

      const response = await llm.chat([
        {
          role: "system",
          content: "You are a precise facts-only correction engine. Write only the corrected grounding statement."
        },
        {
          role: "user",
          content: prompt
        }
      ], { temperature: 0 });

      const correctedFactText = response.content.trim();
      if (correctedFactText.length > 0) {
        log.info(`Drafted correction (pending review): "${correctedFactText}"`);
        await vectorStore.saveCorrectionDraft(item.id, correctedFactText);
        processedCount++;
      }
    } catch (err) {
      log.error(`Failed to process correction for log ID ${item.id}:`, err instanceof Error ? err.message : String(err));
    }
  }

  log.info(`Hallucination correction loop completed. Drafted ${processedCount} corrections for review.`);
  return { count: processedCount };
}

/**
 * Human review of a drafted correction.
 * - "approve": stores the (optionally edited) text as a memory fact, then resolves the log.
 * - "dismiss": resolves the log without writing anything (e.g. the flag was a false positive).
 */
export async function resolveCorrection(
  id: string,
  action: "approve" | "dismiss",
  editedText?: string,
): Promise<{ ok: boolean; error?: string }> {
  const vectorStore = new VectorStore();
  await vectorStore.load();
  const item = (await vectorStore.getHallucinations()).find((l) => l.id === id);
  if (!item) return { ok: false, error: "Log entry not found" };
  if (item.corrected) return { ok: false, error: "Already resolved" };

  if (action === "approve") {
    const text = (editedText ?? item.proposedCorrection ?? "").trim();
    if (!text) return { ok: false, error: "No correction text to approve" };
    const pipeline = new EmbeddingPipeline(vectorStore);
    await pipeline.syncDocument(text, {
      source: `system:correction:${item.id}`,
      category: "system",
      title: `Fact Correction for "${item.query.substring(0, 30)}..."`,
      occurredAt: new Date().toISOString(),
      approvedBy: "human",
    });
    await vectorStore.save();
  }

  await vectorStore.markHallucinationCorrected(item.id);
  log.info(`Correction ${action}d for log ID ${item.id}`);
  return { ok: true };
}
