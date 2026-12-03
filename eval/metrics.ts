/**
 * Retrieval metrics over one ranked list. `hits[i]` holds the indexes of the
 * gold chunks that result i matches (a result can match several, or none).
 */
export type Hits = number[][];

/** Share of gold chunks found anywhere in the top k. */
export function recallAt(hits: Hits, goldCount: number, k: number): number {
  if (goldCount === 0) return 0;
  const found = new Set(hits.slice(0, k).flat());
  return found.size / goldCount;
}

/** Share of the top k results that match any gold chunk (how much is noise). */
export function precisionAt(hits: Hits, k: number): number {
  const top = hits.slice(0, k);
  return top.length === 0 ? 0 : top.filter((h) => h.length > 0).length / k;
}

/** 1 / rank of the first relevant result, 0 if none is retrieved. */
export function reciprocalRank(hits: Hits): number {
  const i = hits.findIndex((h) => h.length > 0);
  return i === -1 ? 0 : 1 / (i + 1);
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
