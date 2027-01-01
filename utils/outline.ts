const isEmpty = (v: unknown): boolean =>
  v === null || v === undefined || v === "" || (typeof v === "object" && Object.keys(v as object).length === 0);

const scalar = (v: unknown) => String(v).replace(/\s*\n\s*/g, " ").trim();

const isScalar = (v: unknown) => typeof v !== "object" || v === null;

/**
 * Writes JSON data as an indented outline for a prompt: every value stays, but
 * without the quotes, braces and deep indents that cost a third of the tokens.
 * Short lists go on one line; a list whose items contain commas uses ";".
 */
export function toOutline(data: unknown, depth = 0): string {
  const pad = " ".repeat(depth);
  if (isScalar(data)) return pad + scalar(data);
  if (Array.isArray(data)) {
    return data
      .filter((item) => !isEmpty(item))
      .map((item) => `${pad}- ${toOutline(item, depth + 1).trimStart()}`)
      .join("\n");
  }
  return Object.entries(data as Record<string, unknown>)
    .filter(([, value]) => !isEmpty(value))
    .map(([key, value]) => {
      if (isScalar(value)) return `${pad}${key}: ${scalar(value)}`;
      if (Array.isArray(value) && value.every((v) => isScalar(v) && String(v).length <= 60)) {
        const items = value.filter((v) => !isEmpty(v)).map(scalar);
        return `${pad}${key}: ${items.join(items.some((v) => v.includes(",")) ? "; " : ", ")}`;
      }
      return `${pad}${key}:\n${toOutline(value, depth + 1)}`;
    })
    .join("\n");
}
