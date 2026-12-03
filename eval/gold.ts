/**
 * Gold chunks are matched by source plus a text snippet, not by chunk id:
 * ids change whenever documents are re-chunked or re-synced.
 */
export interface GoldChunk {
  source: string;
  snippet: string;
}

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function matchesGold(
  doc: { content: string; metadata: Record<string, unknown> },
  gold: GoldChunk,
): boolean {
  return (
    String(doc.metadata.source ?? "") === gold.source &&
    normalize(doc.content).includes(normalize(gold.snippet))
  );
}
