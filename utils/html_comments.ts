/**
 * Removes HTML comments in one pass over the text. A plain regex misses two
 * cases: an opener that only appears once an inner comment is gone
 * ("<!-<!-- x -->- text -->"), and a comment that is never closed, which a
 * browser hides up to the end of the page. Both are removed here.
 */
export function stripHtmlComments(text: string, onComment?: (body: string) => void): string {
  if (!text.includes("<!--")) return text;
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    out.push(text[i++]);
    const n = out.length;
    if (n < 4 || out[n - 1] !== "-" || out[n - 2] !== "-" || out[n - 3] !== "!" || out[n - 4] !== "<") continue;
    out.length = n - 4;
    // "<!-->" and "<!--->" are complete, empty comments.
    if (text.startsWith(">", i) || text.startsWith("->", i)) {
      i = text.indexOf(">", i) + 1;
      continue;
    }
    const end = text.indexOf("-->", i);
    onComment?.(text.slice(i, end === -1 ? text.length : end));
    i = end === -1 ? text.length : end + 3;
  }
  return out.join("");
}
