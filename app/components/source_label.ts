const NAMES: Record<string, string> = {
  "me.json": "Profile",
  "profile.json": "Profile",
  strava: "Strava",
  github: "GitHub",
  "live-tools": "Live data",
};

/** "resume.pdf" -> "Resume", "mcp:notes:notes" -> "Notes": what a visitor would call it. */
export function sourceLabel(source: string): string {
  if (NAMES[source]) return NAMES[source];
  const last = source.split(/[:/]/).filter(Boolean).pop() ?? source;
  const name = NAMES[last] ?? last.replace(/\.(pdf|md|txt|html?|json)$/i, "").replace(/[-_]+/g, " ").trim();
  return name ? name[0].toUpperCase() + name.slice(1) : "Source";
}
