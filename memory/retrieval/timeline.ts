/**
 * Questions about time ("my last run", "swims in May", "which repo did I update
 * most recently"). Similarity search can't answer these: every run reads much
 * alike, so nothing in the embedding says which one is newest, and a top 10
 * can't count 12 swims. When a question names something with dates plus a time,
 * the matching records are picked by kind and date and sorted by date instead.
 */
import { parseDateRange, type DateRange } from "../date_range";
import type { Document, VectorSearchFilter } from "../vector_store/types";
import { canSee, visibilityOf, type Viewer } from "../visibility";

export type Kind = "run" | "ride" | "swim" | "walk" | "hike" | "weight" | "activity" | "repo";

export interface TimeIntent {
  kinds: Kind[];
  range: DateRange | null;
  /** "latest" / "first" sort by date; null lists a whole range in order. */
  order: "latest" | "first" | null;
}

const KIND_WORDS: [Kind, RegExp][] = [
  ["run", /\b(runs?|running|ran|jog(s|ged|ging)?|marathons?|races?|raced)\b/],
  ["ride", /\b(rides?|riding|rode|cycl(e|ed|ing)|bik(e|ed|ing))\b/],
  ["swim", /\b(swims?|swimming|swam)\b/],
  ["walk", /\b(walks?|walked|walking)\b/],
  ["hike", /\b(hik(e|es|ed|ing)|trek(s|ked|king)?)\b/],
  ["weight", /\b(weights?|weight\s*training|gym|strength|lift(ed|ing)?)\b/],
  ["activity", /\b(activit(y|ies)|work\s?outs?|worked out|exercis(e|es|ed|ing)|train(ed|ing)|strava)\b/],
  ["repo", /\b(repos?|repositor(y|ies))\b/],
];

/** "last week" and "how long did it last" are not "the last one". */
const NOT_ORDER = /\b(last|past)\s+(\d+\s+)?(days?|weeks?|months?|years?|weekend|night)\b|\blast(ed)?\s*[?.!]*$|\blast name\b/g;
const LATEST = /\b(last|latest|newest|most recent(ly)?|recent(ly)?|lately)\b/;
const FIRST = /\b(first|earliest|oldest)\b/;

export function parseTimeIntent(question: string, now: Date = new Date()): TimeIntent | null {
  const q = question.toLowerCase();
  const named = KIND_WORDS.filter(([, re]) => re.test(q)).map(([k]) => k);
  // "weight training" also matches "training": the specific kind wins.
  const specific = named.filter((k) => k !== "activity");
  const range = parseDateRange(question, now) ?? yearRange(q);
  // A dated "what did you do" names no kind; it means the activity log.
  const dayQuestion = !named.length && parseDateRange(question, now) && /\bwhat\b.*\b(did|do|done)\b/.test(q);
  const kinds: Kind[] = specific.length ? specific : named.length || dayQuestion ? ["activity"] : [];
  if (!kinds.length) return null;
  const rest = q.replace(NOT_ORDER, " ");
  const order = LATEST.test(rest) ? "latest" : FIRST.test(rest) ? "first" : null;
  return range || order ? { kinds, range, order } : null;
}

/** "in 2025": only used together with a kind, since a bare year is usually about a career. */
function yearRange(q: string): DateRange | null {
  const m = /\b(?:in|during) (20\d{2})\b/.exec(q);
  if (!m) return null;
  return { after: new Date(Date.UTC(+m[1], 0, 1)), before: new Date(Date.UTC(+m[1], 11, 31, 23, 59, 59, 999)), label: m[0] };
}

const SPORT: Partial<Record<Kind, RegExp>> = {
  run: /run/i,
  ride: /ride|cycl/i,
  swim: /swim/i,
  walk: /walk/i,
  hike: /hike/i,
  weight: /weight/i,
};

/** The Strava sport of an activity chunk ("Run", "WeightTraining"), or null for anything else. */
export function sportOfChunk(content: string): string | null {
  return (
    /Strava Activity:[\s\S]*?Type:\s*(\w+)/.exec(content)?.[1] ??
    (/\(ID:\s*\d+\)/.test(content) ? content.trim().split(/\s+/)[0] : null)
  );
}

export function matchesKind(doc: Pick<Document, "content" | "metadata">, kinds: Kind[]): boolean {
  const source = String(doc.metadata.source ?? "");
  // Only the synced repo list has real dates; the older profile import doesn't.
  if (kinds.includes("repo") && source.startsWith("mcp:github:repos")) return true;
  if (!/strava/.test(source) || doc.metadata.type === "key_fact") return false;
  const sport = sportOfChunk(doc.content);
  if (!sport) return false;
  return kinds.some((k) => k === "activity" || SPORT[k]?.test(sport));
}

interface TimeStore {
  getDocumentsByTimeRange(start: Date, end: Date, sourcePrefix?: string): Promise<Document[]>;
}

export interface TimelineResult {
  results: { doc: Document; score: number }[];
  /** Says what the list covers, so the model can count it and knows the date. */
  note: string;
}

const LIST_LIMIT = 40;
const ORDER_LIMIT = 5;
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * "How long have you been at TCS?" needs today's date to work out. Without it
 * the model counts to wherever its training data ended.
 */
export function todayNote(question: string, now: Date = new Date()): string {
  return /\b(how long|how many (years|months|weeks|days)|how old|ago|years of|so far)\b/i.test(question) ? `Today is ${day(now)}.` : "";
}

/** Matching records in date order, or null when the question isn't about time or nothing matches. */
export async function searchTimeline(
  store: TimeStore,
  question: string,
  viewer: NonNullable<VectorSearchFilter["viewer"]>,
  now: Date = new Date(),
): Promise<TimelineResult | null> {
  const intent = parseTimeIntent(question, now);
  if (!intent) return null;
  const { kinds, range, order } = intent;
  const docs = await store.getDocumentsByTimeRange(range?.after ?? new Date(0), range?.before ?? now);
  const matching = docs
    .filter((d) => matchesKind(d, kinds) && canSee(viewer as Viewer, visibilityOf(d.metadata)))
    .map((d) => ({ d, t: new Date(d.occurredAt!).getTime() }))
    .sort((a, b) => (order === "latest" ? b.t - a.t : a.t - b.t));
  if (!matching.length) return null;

  const kept = matching.slice(0, order ? ORDER_LIMIT : LIST_LIMIT);
  const what = kinds.includes("repo") ? "repositories" : kinds.includes("activity") ? "activities" : `${kinds.join(" and ")} activities`;
  const when = range ? ` from ${day(range.after)} to ${day(range.before)}` : "";
  const note = order
    ? `Today is ${day(now)}. The records below are my ${order === "latest" ? "most recent" : "earliest"} ${what}${when}, ${order === "latest" ? "newest" : "oldest"} first.`
    : `Today is ${day(now)}. The records below are ${kept.length === matching.length ? `all ${matching.length}` : `the first ${kept.length} of ${matching.length}`} ${what} I have${when}.`;
  return { results: kept.map(({ d }, i) => ({ doc: d, score: 1 / (i + 1) })), note };
}
