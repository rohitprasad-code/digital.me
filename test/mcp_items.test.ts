import { describe, expect, it } from "vitest";
import { isErrorResult, splitIntoItems } from "../memory/data_processing/mcp_items";

describe("isErrorResult", () => {
  it("flags MCP isError results", () => {
    expect(isErrorResult({ isError: true }, "anything")).toBe(true);
  });

  it("flags error text that used to be embedded as facts", () => {
    expect(
      isErrorResult({}, "❌ API Error: Strava API Error in getAuthenticatedAthlete (401): Authorization Error"),
    ).toBe(true);
    expect(isErrorResult({}, "browserType.launch: Executable doesn't exist at /home/x")).toBe(true);
    expect(isErrorResult({}, "   ")).toBe(true);
  });

  it("keeps real data", () => {
    expect(isErrorResult({}, "🏃 Evening Ride (ID: 1) — 29886.2m on 8/15/2026")).toBe(false);
  });
});

describe("splitIntoItems", () => {
  it("splits Strava text lines into one item per activity", () => {
    const text =
      "🏃 Evening Ride (ID: 19754858026) — 29886.2m on 8/15/2026\n" +
      "🏃 Morning Walk (ID: 19746445708) — 4114.2m on 8/5/2026\n";
    const items = splitIntoItems(text, "strava", "get-recent-activities")!;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      key: "19754858026",
      text: "🏃 Evening Ride (ID: 19754858026) — 29886.2m on 8/15/2026",
      occurredAt: "2026-08-15T00:00:00.000Z",
    });
    expect(items[1].occurredAt).toBe("2026-08-05T00:00:00.000Z");
  });

  it("splits JSON lists into one item per entry with a stable key", () => {
    const content = {
      items: [
        { id: 42, name: "digital.me", description: "RAG agent", updated_at: "2026-11-01T10:00:00Z" },
        { id: 7, name: "termux-config" },
      ],
    };
    const items = splitIntoItems(content, "github", "search_repositories")!;
    expect(items.map((i) => i.key)).toEqual(["42", "7"]);
    expect(items[0].text).toContain("digital.me");
    expect(items[0].text).not.toContain("termux-config");
    expect(items[0].occurredAt).toBe("2026-11-01T10:00:00.000Z");
    expect(JSON.parse(items[1].rawData)).toEqual({ id: 7, name: "termux-config" });
  });

  it("returns null for non-list results so they stay one document", () => {
    expect(splitIntoItems("Just some prose.\nNo ids here.", "x", "y")).toBeNull();
    expect(splitIntoItems({ name: "profile" }, "x", "y")).toBeNull();
    expect(splitIntoItems({ items: [] }, "x", "y")).toBeNull();
  });
});
