/**
 * Decides which MCP servers a question needs. No servers means the fixed
 * workflow (retrieve, then one generation call) answers it; any server means
 * the tool-calling agent runs, with only those servers' tools.
 *
 * Memory already holds the resume, GitHub repos, Strava activities and notes,
 * so a tool is needed only for live state (presence, devices, the web) or for
 * data that isn't ingested (commits, file contents, fresh activity totals).
 * A server is opt-in: one with no rule here is never picked.
 */

/** Words that ask for something newer than the last sync. */
const FRESH = /\b(right now|currently|today|tonight|this (week|month|year)|so far|recent(ly)?|latest|last|newest|just now)\b/i;

type Rule = (q: string) => boolean;

export const SERVER_RULES: Record<string, Rule> = {
  strava: (q) =>
    /\bstrava\b.*\b(today|this (week|month|year)|so far|total)\b/i.test(q) ||
    (FRESH.test(q) && /\b(run|ran|runs|ride|rode|swim|swam|walk|hike|workout|activit(y|ies)|kilomet(er|re)s?|km)\b/i.test(q)) ||
    /\b(total|how many) (km|kilomet(er|re)s?|miles)\b/i.test(q),
  github: (q) =>
    /\b(commit(s|ted)?|readme|pull requests?|open issues?|source (code|file)|file contents?)\b/i.test(q) ||
    (FRESH.test(q) && /\b(push(ed)?|github activity)\b/i.test(q)),
  "presence-monitor": (q) =>
    /\b(in a (meeting|call)|on a call|away from (your|the) (computer|desk|mac)|are you (away|idle|busy|free|afk|there))\b/i.test(q) ||
    (/\b(right now|currently|at the moment)\b/i.test(q) && /\b(doing|using|app|working on|open|focus(ed)?)\b/i.test(q)),
  "smart-home": (q) =>
    /\b(lamp|lights?|bulbs?|plugs?|thermostat|smart home|smart plug|devices? (on|off|status)|local network)\b/i.test(q),
  "web-search": (q) =>
    /\b(search the web|google (it|for)|look (it )?up|weather|news|release notes?|stock price)\b/i.test(q) ||
    /\b(latest|newest|current)\b.*\b(release|version)\b/i.test(q) ||
    /\bwho is (?!your\b|you\b)/i.test(q),
  notes: (q) => /\b(my notes|in (your|my) notes|learning log|note(s)? (about|on))\b/i.test(q),
};

export function relevantServers(servers: string[], query: string): string[] {
  return servers.filter((s) => SERVER_RULES[s]?.(query) ?? false);
}

/** Tool names are `${server}_${tool}` with dashes turned into underscores. */
export function toolBelongsTo(toolName: string, servers: string[]): boolean {
  return servers.some((s) => toolName.startsWith(`${s.replace(/-/g, "_")}_`));
}
