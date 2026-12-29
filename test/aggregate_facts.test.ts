import { describe, it, expect } from "vitest";
import { aggregateFacts, parseActivities, sportOf } from "../memory/data_processing/aggregate_facts";

const doc = (content: string, metadata: Record<string, unknown>) => ({ id: "x", content, metadata });

describe("sportOf", () => {
  it("guesses the sport from the name", () => {
    expect(sportOf("Sinhagad Epic Trail 30KM")).toBe("Run");
    expect(sportOf("10K Mumbai Run")).toBe("Run");
    expect(sportOf("Evening Ride")).toBe("Ride");
    expect(sportOf("Morning Walk")).toBe("Walk");
    expect(sportOf("Afternoon Weight Training")).toBe("Other");
  });
});

describe("parseActivities", () => {
  it("reads both Strava formats and de-duplicates repeated snapshots", () => {
    const list = "🏃 Sinhagad Epic Trail 30KM (ID: 1) — 28400m on 6/27/2026\n🏃 Evening Ride (ID: 2) — 29886.2m on 8/15/2026";
    const acts = parseActivities([
      { content: list },
      { content: list }, // the same list synced twice
      { content: "Strava Activity: 10K Mumbai Run\nType: Run (Run)\nDate: 2026-02-22T06:31:28Z\nDistance: 10.01 km" },
    ]);
    expect(acts.map((a) => [a.name, a.type, Math.round(a.meters)])).toEqual([
      ["Sinhagad Epic Trail 30KM", "Run", 28400],
      ["Evening Ride", "Ride", 29886],
      ["10K Mumbai Run", "Run", 10010],
    ]);
  });
});

describe("parseActivities, newer Strava server", () => {
  it("reads the sport, km and N/A", () => {
    const acts = parseActivities([
      { content: "Run Night Run (ID: 9) — 42.33 km on 12/5/2026" },
      { content: "WeightTraining Evening Weight Training (ID: 8) — N/A on 12/11/2026" },
    ]);
    expect(acts.map((a) => [a.name, a.type, Math.round(a.meters)])).toEqual([
      ["Night Run", "Run", 42330],
      ["Evening Weight Training", "WeightTraining", 0],
    ]);
  });
});

describe("aggregateFacts", () => {
  const docs = [
    doc("GitHub Profile: A (@a)\nStats: 24 repos, 2 followers", { source: "github", type: "github_profile" }),
    doc("🏃 Sinhagad Epic Trail 30KM (ID: 1) — 28400m on 6/27/2026 | 🏃 Night Run (ID: 3) — 4140m on 2/21/2026", { source: "mcp:strava:activities" }),
    doc("🏃 Evening Ride (ID: 2) — 29886.2m on 8/15/2026", { source: "mcp:strava:activities" }),
  ];
  const facts = aggregateFacts(docs as never);
  const by = (k: string) => facts.find((f) => f.itemKey === k);

  it("states the repo count", () => {
    expect(by("fact:github_repo_count")?.text).toContain("I have 24 public repositories");
  });
  it("finds the longest run, not the longest activity", () => {
    expect(by("fact:longest_run")?.text).toContain("Sinhagad Epic Trail 30KM, 28.4 km on 27 Jun 2026");
    expect(by("fact:longest_ride")?.text).toContain("Evening Ride, 29.9 km");
  });
  it("dates the run fact so time filters can find it", () => {
    expect(by("fact:longest_run")?.metadata).toMatchObject({ category: "dynamic", occurredAt: "2026-06-27T00:00:00.000Z" });
  });
  it("returns nothing without the source data", () => {
    expect(aggregateFacts([])).toEqual([]);
  });
});
