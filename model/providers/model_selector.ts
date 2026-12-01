export interface ModelInfo {
  id: string;
  aliases?: string[];
  eligible?: boolean;
  score?: number;
  createdAt?: number;
  contextWindow?: number;
}

export interface ModelSelectorConfig {
  provider: string;
  envVars: string[];
  fallback: string;
  listModels: () => Promise<ModelInfo[]>;
  preferred?: RegExp[];
}

const CACHE_TTL = 5 * 60 * 1000;

export function rankModels(models: ModelInfo[], preferred: RegExp[] = []): string | null {
  const candidates = models.filter((m) => m.eligible !== false);
  if (candidates.length === 0) return null;
  const prefIndex = (id: string) => {
    const i = preferred.findIndex((p) => p.test(id));
    return i === -1 ? preferred.length : i;
  };
  candidates.sort(
    (a, b) =>
      prefIndex(a.id) - prefIndex(b.id) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.createdAt ?? 0) - (a.createdAt ?? 0) ||
      (b.contextWindow ?? 0) - (a.contextWindow ?? 0),
  );
  return candidates[0].id;
}

export interface ModelSelector {
  resolve(requested?: string): Promise<string>;
  verify(): Promise<string>;
  reset(): void;
}

export function createModelSelector(config: ModelSelectorConfig): ModelSelector {
  let list: { at: number; models: Promise<ModelInfo[]> } | null = null;
  let lastPick: string | null = null;

  function models(): Promise<ModelInfo[]> {
    if (list && Date.now() - list.at < CACHE_TTL) return list.models;
    const entry = { at: Date.now(), models: config.listModels() };
    list = entry;
    entry.models.catch(() => {
      if (list === entry) list = null;
    });
    return entry.models;
  }

  function explicit(requested?: string): string | undefined {
    const value = requested || config.envVars.map((v) => process.env[v]).find(Boolean);
    return value && value !== "auto" ? value : undefined;
  }

  return {
    async resolve(requested?: string): Promise<string> {
      const pinned = explicit(requested);
      if (pinned) return pinned;
      try {
        const best = rankModels(await models(), config.preferred);
        if (best) {
          if (best !== lastPick) console.log(`${config.provider} /model_selected: ${best}`);
          lastPick = best;
          return best;
        }
        console.warn(`${config.provider}: no usable model listed; using ${config.fallback}`);
      } catch (err) {
        console.warn(
          `${config.provider}: model auto-select failed (${
            err instanceof Error ? err.message : String(err)
          }); using ${config.fallback}`,
        );
      }
      return config.fallback;
    },

    async verify(): Promise<string> {
      const listed = await models(); // throws on bad key / unreachable host
      const model = explicit() ?? rankModels(listed, config.preferred);
      if (!model) throw new Error(`${config.provider}: no usable model available`);
      const exists = listed.some((m) => m.id === model || m.aliases?.includes(model));
      if (!exists) {
        throw Object.assign(new Error(`${config.provider}: model "${model}" not found`), {
          status: 404,
        });
      }
      return model;
    },

    reset() {
      list = null;
      lastPick = null;
    },
  };
}
