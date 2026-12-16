import { VectorStore } from "../memory/vector_store";
import { EmbeddingPipeline } from "./embedding_pipeline";
import { FactStore, type StoredFact } from "../memory/facts/fact_store";
import { extractFacts } from "../memory/facts/extractor";
import { getLLMProvider } from "../model/providers/provider";
import type { ChatMessage } from "../model/providers/provider";
import { log } from "../utils/logger";

/** Embeds an approved fact into conversational memory. */
async function embedFact(fact: StoredFact) {
  const vectorStore = new VectorStore();
  await vectorStore.load();
  await new EmbeddingPipeline(vectorStore).syncDocument(fact.text, {
    source: `conversation:fact:${fact.id}`,
    category: "conversational",
    title: "Fact from a conversation",
    occurredAt: fact.createdAt,
    approvedBy: "human",
  });
  await vectorStore.save();
}

export function resolveFact(id: string, action: "approve" | "reject", editedText?: string) {
  return new FactStore().resolve(id, action, embedFact, editedText);
}

/** Runs after a chat reply; failures are logged and never reach the user. */
export async function proposeFactsFrom(turns: ChatMessage[]): Promise<void> {
  try {
    const llm = getLLMProvider();
    const facts = await extractFacts(turns, (m, o) => llm.chat(m, o));
    if (!facts.length) return;
    const lastUser = [...turns].reverse().find((t) => t.role === "user")?.content ?? "";
    const added = await new FactStore().addPending(facts, lastUser);
    log.info(`Facts /proposed: ${added.length} pending (${facts.length - added.length} already known)`);
  } catch (err) {
    log.error("Facts /extract failed:", err instanceof Error ? err.message : String(err));
  }
}
