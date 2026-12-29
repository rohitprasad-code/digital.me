/**
 * Can the twin answer right now? It needs the memory store and at least one
 * model provider:
 *   ok        both work, on the preferred provider
 *   degraded  answering on a backup provider
 *   down      no memory store, or no provider at all
 */
import { VectorStore } from "../memory/vector_store";
import { AVAILABLE_PROVIDERS, checkProviderHealth, fallbackDisabled } from "../model/providers/provider";
import { logger } from "./logger";

export interface HealthReport {
  status: "ok" | "degraded" | "down";
  store: boolean;
  /** The provider that would answer first, or null. */
  provider: string | null;
}

export interface HealthDeps {
  store: () => Promise<unknown>;
  provider: (id: string) => Promise<unknown>;
  preferred: string;
  backups: string[];
  timeoutMs?: number;
}

export async function checkHealth({ store, provider, preferred, backups, timeoutMs = 4000 }: HealthDeps): Promise<HealthReport> {
  const works = async (name: string, check: () => Promise<unknown>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("timed out")), timeoutMs)));
      await Promise.race([check(), timeout]);
      return true;
    } catch (e) {
      logger.warn(`Health /${name}: ${String(e).slice(0, 160)}`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  const [storeOk, preferredOk] = await Promise.all([works("store", store), works(preferred, () => provider(preferred))]);
  let answering = preferredOk ? preferred : null;
  if (!preferredOk) {
    // Backups are only asked when they're needed.
    const up = await Promise.all(backups.map((id) => works(id, () => provider(id))));
    answering = backups.find((_, i) => up[i]) ?? null;
  }
  const status = !storeOk || !answering ? "down" : preferredOk ? "ok" : "degraded";
  return { status, store: storeOk, provider: answering };
}

const TTL_MS = 30_000;
let cached: { at: number; report: Promise<HealthReport> } | null = null;
let vectorStore: VectorStore | null = null;

/** Shared for 30 s, so frequent or public polling can't load the database or the providers. */
export function health(): Promise<HealthReport> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.report;
  const preferred = (process.env.LLM_PROVIDER || "groq").toLowerCase();
  const report = checkHealth({
    // A cheap read that needs a live connection and the documents table.
    store: () => (vectorStore ??= new VectorStore()).getDocumentsByTimeRange(new Date(0), new Date(0)),
    provider: checkProviderHealth,
    preferred,
    backups: fallbackDisabled() ? [] : AVAILABLE_PROVIDERS.map((p) => p.id).filter((id) => id !== preferred),
  });
  cached = { at: Date.now(), report };
  return report;
}
