import { transformMcpDataToNarrative } from "./mcp_transformer";

export interface McpItem {
  /** Stable id of the real-world thing (activity id, repo id). */
  key: string;
  /** Text that gets embedded. */
  text: string;
  /** Raw item, kept for the weekly report. */
  rawData: string;
  /** When the item happened (ISO), if known. */
  occurredAt?: string;
}

/**
 * Tool failures must never be stored as facts ("❌ API Error ... 401" was being
 * embedded and could be retrieved as if it were true).
 */
export function isErrorResult(result: unknown, rawText: string): boolean {
  if (result && typeof result === "object" && (result as { isError?: unknown }).isError) {
    return true;
  }
  const head = rawText.trim().slice(0, 200);
  return (
    head.length === 0 ||
    /^(❌|error\b)/i.test(head) ||
    /\b(API Error|Authorization Error|Executable doesn't exist)\b/i.test(head)
  );
}

const dateOf = (item: Record<string, unknown>): string | undefined => {
  const raw = item.start_date || item.updated_at || item.created_at || item.date;
  if (!raw) return undefined;
  const d = new Date(String(raw));
  return isNaN(d.getTime()) ? undefined : d.toISOString();
};

const ID_LINE = /\(ID:\s*(\d+)\)/;
const US_DATE = /\bon (\d{1,2})\/(\d{1,2})\/(\d{4})\b/;

/**
 * Splits a tool result into one item per real-world thing, so each gets its own
 * small chunk instead of one ~900-token blob. Returns null when the result isn't
 * a list (the caller then stores it as a single document).
 */
export function splitIntoItems(
  content: unknown,
  serverName: string,
  toolName: string,
  config?: { itemTemplate?: string; narrativeTemplate?: string },
): McpItem[] | null {
  // JSON list: an array, or an object with items / repositories / activities.
  if (content && typeof content === "object") {
    const rec = content as Record<string, unknown>;
    const list = Array.isArray(content)
      ? content
      : [rec.items, rec.repositories, rec.activities].find(Array.isArray);
    if (!Array.isArray(list) || list.length === 0) return null;

    return list
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .map((item) => ({
        key: String(item.id ?? item.name ?? JSON.stringify(item)),
        // Reuse the existing templates by rendering a one-item list.
        text: transformMcpDataToNarrative([item], serverName, toolName, config)
          .contentText,
        rawData: JSON.stringify(item),
        occurredAt: dateOf(item),
      }));
  }

  // Text list where every line names an item, e.g.
  // "🏃 Evening Ride (ID: 19754858026) — 29886.2m on 8/15/2026"
  if (typeof content === "string") {
    const lines = content.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0 || !lines.every((l) => ID_LINE.test(l))) return null;

    return lines.map((line) => {
      const m = line.match(US_DATE);
      return {
        key: line.match(ID_LINE)![1],
        text: line,
        rawData: line,
        occurredAt: m
          ? new Date(Date.UTC(+m[3], +m[1] - 1, +m[2])).toISOString()
          : undefined,
      };
    });
  }

  return null;
}
