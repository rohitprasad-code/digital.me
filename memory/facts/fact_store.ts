import fs from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import type { ExtractedFact } from "./extractor";

export type FactStatus = "pending" | "approved" | "rejected";

export interface StoredFact {
  id: string;
  text: string;
  confidence: number;
  status: FactStatus;
  createdAt: string;
  resolvedAt?: string;
  /** The user message the fact came from, so a reviewer can check it. */
  sourceMessage: string;
}

const normalise = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Proposed facts live in a JSON file until a person approves or rejects them. */
export class FactStore {
  constructor(private file = process.env.FACTS_FILE || path.join(process.cwd(), "data", "facts", "facts.json")) {}

  async list(status?: FactStatus): Promise<StoredFact[]> {
    try {
      const all = JSON.parse(await fs.readFile(this.file, "utf8")) as StoredFact[];
      return status ? all.filter((f) => f.status === status) : all;
    } catch {
      return [];
    }
  }

  private async write(facts: StoredFact[]) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(facts, null, 2));
    await fs.rename(tmp, this.file);
  }

  /** Adds facts as pending, skipping any already proposed (rejected ones included). */
  async addPending(facts: ExtractedFact[], sourceMessage: string): Promise<StoredFact[]> {
    const all = await this.list();
    const seen = new Set(all.map((f) => normalise(f.text)));
    const added: StoredFact[] = [];
    for (const fact of facts) {
      const key = normalise(fact.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      added.push({
        id: randomUUID(),
        text: fact.text,
        confidence: fact.confidence,
        status: "pending",
        createdAt: new Date().toISOString(),
        sourceMessage: sourceMessage.slice(0, 500),
      });
    }
    if (added.length) await this.write([...all, ...added]);
    return added;
  }

  /**
   * Approve or reject a pending fact. Approving runs `embed` first, so a fact
   * is only marked approved once it is in memory.
   */
  async resolve(
    id: string,
    action: "approve" | "reject",
    embed: (fact: StoredFact) => Promise<void>,
    editedText?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const all = await this.list();
    const fact = all.find((f) => f.id === id);
    if (!fact) return { ok: false, error: "Fact not found" };
    if (fact.status !== "pending") return { ok: false, error: "Already resolved" };
    if (action === "approve") {
      const text = (editedText ?? fact.text).trim();
      if (!text) return { ok: false, error: "No fact text to approve" };
      fact.text = text;
      await embed(fact);
    }
    fact.status = action === "approve" ? "approved" : "rejected";
    fact.resolvedAt = new Date().toISOString();
    await this.write(all);
    return { ok: true };
  }
}
