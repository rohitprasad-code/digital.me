/**
 * Facts that no single chunk holds: a count or a maximum across many chunks
 * ("How many repos do you have?", "What's your longest run?"). Vector search
 * can only return chunks, so these are computed after a sync and stored as
 * small chunks of their own. Each has a stable itemKey, so the next sync
 * replaces it instead of adding another.
 */
import type { Document } from "../vector_store/types";

export interface AggregateFact {
  itemKey: string;
  text: string;
  metadata: Record<string, unknown>;
}

export interface Activity {
  name: string;
  meters: number;
  date: Date;
  /** Run, Ride, Swim, Walk, Hike, ... when the source says; otherwise guessed from the name. */
  type: string;
}

const NOT_A_RUN = /\b(ride|cycl|bike|swim|walk|hike|yoga|weight|workout|row)/i;
const IS_RUN = /\b(run|jog|trail|marathon|\d+\s*k\b|\d+\s*km\b)/i;

/** Guesses the sport from an activity name when the source gives no type. */
export function sportOf(name: string): string {
  if (/\b(ride|cycl|bike)/i.test(name)) return "Ride";
  if (/\bswim/i.test(name)) return "Swim";
  if (/\bwalk/i.test(name)) return "Walk";
  if (/\bhike/i.test(name)) return "Hike";
  if (IS_RUN.test(name) && !NOT_A_RUN.test(name)) return "Run";
  return "Other";
}

/**
 * Reads activities out of the Strava chunk formats and de-duplicates them
 * (the synced "recent activities" lists repeat the same activity many times):
 *   "Strava Activity: 10K Mumbai Run | Type: Run (Run) | Date: 2026-02-22T06:31:28Z | ... | Distance: 10.01 km"
 *   "🏃 Sinhagad Epic Trail 30KM (ID: 123) — 28400m on 6/27/2026"
 *   "Run Morning Run (ID: 456) — 5.01 km on 12/9/2026"  (newer server: sport first, km or N/A)
 */
export function parseActivities(docs: Pick<Document, "content">[]): Activity[] {
  const seen = new Map<string, Activity>();
  for (const { content } of docs) {
    const legacy = /Strava Activity:\s*(.+?)\s*(?:\n|\|)\s*Type:\s*(\w+)[\s\S]*?Date:\s*(\S+)[\s\S]*?Distance:\s*([\d.]+)\s*km/i.exec(content);
    if (legacy) {
      const [, name, type, date, km] = legacy;
      const a = { name: name.trim(), type, date: new Date(date), meters: parseFloat(km) * 1000 };
      seen.set(`${a.name}|${a.date.toISOString().slice(0, 10)}`, a);
      continue;
    }
    for (const m of content.matchAll(/(?:^|\n|\|)\s*(\S*)\s*(.+?)\s*\(ID:\s*\d+\)\s*[—-]\s*(?:([\d.]+)\s*(km|m)|N\/A) on (\d{1,2})\/(\d{1,2})\/(\d{4})/g)) {
      const [, lead, name, distance, unit, mo, d, y] = m;
      const meters = distance ? parseFloat(distance) * (unit === "km" ? 1000 : 1) : 0;
      const type = unit === "m" ? sportOf(name) : lead;
      const a = { name: name.trim(), type, date: new Date(Date.UTC(+y, +mo - 1, +d)), meters };
      seen.set(`${a.name}|${a.date.toISOString().slice(0, 10)}`, a);
    }
  }
  return [...seen.values()];
}

const fmtDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const km = (m: number) => `${(m / 1000).toFixed(1)} km`;

export function aggregateFacts(docs: Document[]): AggregateFact[] {
  const facts: AggregateFact[] = [];

  const profile = docs.find((d) => d.metadata.type === "github_profile");
  const repoCount = profile && /Stats:\s*(\d+)\s*repos/i.exec(profile.content);
  if (repoCount) {
    facts.push({
      itemKey: "fact:github_repo_count",
      text: `Number of GitHub repositories: I have ${repoCount[1]} public repositories on GitHub (Stats: ${repoCount[1]} repos).`,
      metadata: { source: "github", type: "key_fact", name: "github_repo_count", category: "static" },
    });
  }

  const activities = parseActivities(docs.filter((d) => /strava/i.test(String(d.metadata.source ?? ""))));
  for (const sport of ["Run", "Ride"]) {
    const longest = activities.filter((a) => a.type === sport).sort((a, b) => b.meters - a.meters)[0];
    if (!longest) continue;
    const noun = sport === "Run" ? "run" : "ride";
    facts.push({
      itemKey: `fact:longest_${noun}`,
      text: `Longest ${noun} on Strava: ${longest.name}, ${km(longest.meters)} on ${fmtDate(longest.date)}. My longest ${noun} so far is ${longest.name} (${km(longest.meters)}).`,
      metadata: { source: "strava", type: "key_fact", name: `longest_${noun}`, category: "dynamic", occurredAt: longest.date.toISOString() },
    });
  }
  return facts;
}
