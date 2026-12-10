/**
 * Finds the time window a question is about ("on 15 August 2026", "in January
 * 2026", "New Year's Eve 2025", "last week") so retrieval can filter on
 * occurred_at instead of hoping the embedding notices the date.
 *
 * Days are whole UTC days: activity timestamps are stored as the activity's
 * local wall-clock time with a "Z" suffix, so a UTC day is the local day.
 * Returns null when there's no date, or only a bare year (too broad, and
 * usually about a career, e.g. "since 2024").
 */
export interface DateRange {
  after: Date;
  before: Date;
  /** The phrase that matched, for logs. */
  label: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = `(${MONTHS.map((m) => `${m}|${m.slice(0, 3)}`).join("|")})\\.?`;
const monthIndex = (m: string) => MONTHS.findIndex((full) => full.startsWith(m.toLowerCase().slice(0, 3)));

const dayStart = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const dayEnd = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d, 23, 59, 59, 999));
const oneDay = (y: number, m: number, d: number, label: string): DateRange => ({ after: dayStart(y, m, d), before: dayEnd(y, m, d), label });

const HOLIDAYS: [RegExp, number, number][] = [
  [/new\s*year'?s\s*eve/, 11, 31],
  [/new\s*year'?s(\s*day)?/, 0, 1],
  [/christmas\s*eve/, 11, 24],
  [/christmas(\s*day)?/, 11, 25],
];

export function parseDateRange(query: string, now: Date = new Date()): DateRange | null {
  const q = query.toLowerCase();
  const year = now.getUTCFullYear();
  let m: RegExpExecArray | null;

  // "15 August 2026", "15th Aug", "on 3 May"
  if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}(?:,?\\s+(\\d{4}))?\\b`).exec(q))) {
    return oneDay(m[3] ? +m[3] : year, monthIndex(m[2]), +m[1], m[0]);
  }
  // "August 15, 2026", "Aug 15"
  if ((m = new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`).exec(q))) {
    return oneDay(m[3] ? +m[3] : year, monthIndex(m[1]), +m[2], m[0]);
  }
  // ISO "2026-08-15"
  if ((m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(q))) {
    return oneDay(+m[1], +m[2] - 1, +m[3], m[0]);
  }
  // Holidays, with an optional year: "New Year's Eve 2025"
  for (const [re, mo, d] of HOLIDAYS) {
    const h = new RegExp(`${re.source}(?:\\s+(\\d{4}))?`).exec(q);
    if (h) return oneDay(h[h.length - 1] ? +h[h.length - 1] : year, mo, d, h[0]);
  }
  // "January 2026", "in May" (whole month). Requires a year, or "in <month>",
  // so the word "may" on its own ("may I ask") doesn't count.
  if ((m = new RegExp(`\\b${MONTH_RE}\\s+(\\d{4})\\b`).exec(q)) || (m = new RegExp(`\\bin\\s+${MONTH_RE}\\b`).exec(q))) {
    const mo = monthIndex(m[1]);
    const y = m[2] ? +m[2] : year;
    return { after: dayStart(y, mo, 1), before: dayEnd(y, mo + 1, 0), label: m[0] };
  }

  const today = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()] as const;
  if (/\byesterday\b/.test(q)) return oneDay(today[0], today[1], today[2] - 1, "yesterday");
  if (/\btoday\b|\bthis morning\b|\btonight\b/.test(q)) return oneDay(...today, "today");
  if (/\b(last|past) (7 days|week)\b/.test(q)) return { after: dayStart(today[0], today[1], today[2] - 7), before: dayEnd(...today), label: "last week" };
  if (/\bthis week\b/.test(q)) {
    const dow = (now.getUTCDay() + 6) % 7; // Monday = 0
    return { after: dayStart(today[0], today[1], today[2] - dow), before: dayEnd(...today), label: "this week" };
  }
  if (/\b(last|past) (30 days|month)\b/.test(q)) return { after: dayStart(today[0], today[1], today[2] - 30), before: dayEnd(...today), label: "last month" };
  if (/\bthis month\b/.test(q)) return { after: dayStart(today[0], today[1], 1), before: dayEnd(...today), label: "this month" };
  return null;
}
