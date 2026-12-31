/**
 * Inline citations. The prompt asks the model to put the chunk id after each
 * claim ("... since Nov 2024 [c2]."). After generation the ids are checked
 * against the chunks that were actually in the context: invented ids are
 * removed, and sentences with no citation are reported so they can be logged.
 */
export const CITATION = /\[(c\d+|live)\]/g;
const CITATION_ID = /^(?:c\d+|live)$/;

export interface CitationCheck {
  /** The answer with invented citations removed. */
  text: string;
  /** Valid ids, in order of first use. */
  cited: string[];
  /** Ids the model cited that were not in the context. */
  invalid: string[];
  /** Sentences that state something but cite nothing. */
  uncited: string[];
  /** Valid citations / all citations; 1 when there are none. */
  validRate: number;
}

/** Sentences short enough to be greetings or refusals don't need a source. */
const NEEDS_SOURCE = /\d|[A-Z][a-z]+ [A-Z]|\b(I|my)\b/;

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])(?:\s*\[(?:c\d+|live)\])*\s+(?=[A-Z"(])|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * gpt-oss often writes 【c2】, 【c1, c3】 or 【c2†L1】 instead of [c2]; one form
 * from here on, or the marker shows up as text and its source is lost.
 */
export function normalizeCitations(text: string): string {
  // Find the brackets first, then check each part. One regex for the whole list
  // takes exponential time on a long unclosed one, which freezes the server.
  return text.replace(/[【[]([^【】[\]]*)[】\]]/g, (whole, list: string) => {
    const ids: string[] = [];
    let inNote = false; // after "†", a comma can be part of the note: 【c2†L1, L5】
    for (const part of list.split(/[,;]/)) {
      const [id, note] = part.split("†", 2);
      if (CITATION_ID.test(id.trim())) ids.push(id.trim());
      else if (!inNote) return whole;
      inNote ||= note !== undefined;
    }
    return ids.map((id) => `[${id}]`).join("");
  });
}

export function checkCitations(rawAnswer: string, contextIds: Iterable<string>): CitationCheck {
  const answer = normalizeCitations(rawAnswer);
  const known = new Set(contextIds);
  const cited: string[] = [];
  const invalid: string[] = [];
  let total = 0;
  const text = answer
    .replace(/\s?\[(c\d+|live)\]/g, (m, id: string) => {
      total++;
      if (known.has(id)) {
        if (!cited.includes(id)) cited.push(id);
        return m;
      }
      invalid.push(id);
      return "";
    })
    .trim();
  const uncited = splitSentences(answer)
    .filter((s) => !/\[(c\d+|live)\]/.test(s) && !/\[(c\d+|live)\]/.test(answer.slice(answer.indexOf(s) + s.length, answer.indexOf(s) + s.length + 12)))
    .filter((s) => s.length > 25 && NEEDS_SOURCE.test(s));
  return { text, cited, invalid, uncited, validRate: total === 0 ? 1 : (total - invalid.length) / total };
}

/** Removes the markers for display; the sources are shown as chips instead. */
export function stripCitations(text: string): string {
  return text.replace(/\s?\[(c\d+|live)\]/g, "");
}
