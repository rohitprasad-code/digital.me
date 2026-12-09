/**
 * Contextual retrieval (Anthropic, "Introducing Contextual Retrieval"): a short
 * line saying where a chunk comes from, put in front of it before embedding
 * and full-text indexing, so a chunk like "Led a team of 4" still knows which
 * job it belongs to. Built from metadata only: no LLM call.
 */
const SOURCE_NAMES: Record<string, string> = {
  "resume.pdf": "Resume",
  "me.json": "Profile",
  strava: "Strava",
  "mcp:strava:activities": "Strava",
  github: "GitHub",
  "mcp:github:repos": "GitHub",
  linkedin: "LinkedIn",
};

const label = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function contextLine(meta: Record<string, unknown>): string {
  const str = (k: string) => (typeof meta[k] === "string" && meta[k] ? (meta[k] as string) : undefined);
  const source = str("source");
  const parts: string[] = [];
  parts.push(source ? SOURCE_NAMES[source] ?? source : "Unknown source");
  const type = str("type");
  if (type && type !== "document") parts.push(label(type.replace(/^(strava|github|linkedin)_/, "")));
  const section = str("sectionHeading");
  if (section) parts.push(section);
  const name = str("name") ?? str("title");
  if (name) parts.push(name);
  const date = str("start_date") ?? str("occurredAt");
  const when = date ? ` (${date.slice(0, 10)})` : "";
  return `From ${parts.join(" › ")}${when}:`;
}

export const withContext = (content: string, meta: Record<string, unknown>) => `${contextLine(meta)}\n${content}`;
