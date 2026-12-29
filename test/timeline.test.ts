import { describe, it, expect } from "vitest";
import { parseTimeIntent, searchTimeline, todayNote } from "../memory/retrieval/timeline";

const now = new Date("2026-12-14T10:00:00Z");
const intent = (q: string) => {
  const i = parseTimeIntent(q, now);
  return i && [i.kinds.join("+"), i.order, i.range && `${i.range.after.toISOString().slice(0, 10)}..${i.range.before.toISOString().slice(0, 10)}`];
};

describe("parseTimeIntent", () => {
  it.each([
    ["When was your last run?", ["run", "latest", null]],
    ["When did you first log a swim?", ["swim", "first", null]],
    ["Been on any rides lately?", ["ride", "latest", null]],
    ["Which of your repos was updated most recently?", ["repo", "latest", null]],
    ["How far did you run last week?", ["run", null, "2026-12-07..2026-12-14"]],
    ["What was your last run in August 2026?", ["run", "latest", "2026-08-01..2026-08-31"]],
    ["How many weight training sessions in January 2026?", ["weight", null, "2026-01-01..2026-01-31"]],
    ["How many runs did you do in 2025?", ["run", null, "2025-01-01..2025-12-31"]],
    ["What did you do on 5 December 2026?", ["activity", null, "2026-12-05..2026-12-05"]],
  ])("%s", (q, want) => expect(intent(q)).toEqual(want));

  it.each([
    "What was your last job?",
    "What's your longest run?",
    "How long did your run last?",
    "Walk me through your work history.",
    "What did you do in 2024 at HighRadius?",
    "What's your latest project?",
  ])("leaves this to similarity search: %s", (q) => expect(intent(q)).toBeNull());
});

const strava = (id: string, content: string, date: string) => ({ id, content, metadata: { source: "mcp:strava:activities" }, occurredAt: `${date}T00:00:00Z` });
const docs = [
  strava("old", "Run Morning Run (ID: 1) — 5 km on 8/9/2026", "2026-08-09"),
  strava("new", "Run Night Run (ID: 2) — 42 km on 12/5/2026", "2026-12-05"),
  strava("walk", "Walk Evening Run Club Walk (ID: 3) — 2 km on 12/13/2026", "2026-12-13"),
  { id: "fact", content: "Longest run on Strava", metadata: { source: "strava", type: "key_fact" }, occurredAt: "2026-12-13T00:00:00Z" },
];
const store = {
  getDocumentsByTimeRange: async (from: Date, to: Date) => docs.filter((d) => new Date(d.occurredAt) >= from && new Date(d.occurredAt) <= to),
};
const ids = async (q: string, viewer: "owner" | "public" = "owner") => (await searchTimeline(store, q, viewer, now))?.results.map((r) => r.doc.id) ?? null;

describe("searchTimeline", () => {
  it("puts the newest matching record first, and only that sport", async () => {
    expect(await ids("When was your last run?")).toEqual(["new", "old"]);
    expect(await ids("When was your first run?")).toEqual(["old", "new"]);
  });
  it("lists everything in a range and says how many there are", async () => {
    const r = await searchTimeline(store, "What workouts did you do in December 2026?", "owner", now);
    expect(r!.results.map((x) => x.doc.id)).toEqual(["new", "walk"]);
    expect(r!.note).toContain("Today is 14 December 2026");
    expect(r!.note).toContain("all 2 activities I have from 1 December 2026 to 31 December 2026");
  });
  it("never returns private records to a visitor", async () => {
    expect(await ids("When was your last run?", "public")).toBeNull();
  });
  it("returns null when nothing matches, so similarity search can try", async () => {
    expect(await ids("When was your last swim?")).toBeNull();
  });
});

describe("todayNote", () => {
  it("gives the date only to questions that need it", () => {
    expect(todayNote("How long have you been at TCS?", now)).toBe("Today is 14 December 2026.");
    expect(todayNote("Where do you work?", now)).toBe("");
  });
});
