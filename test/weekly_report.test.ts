import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ load: vi.fn(), docs: vi.fn(), chat: vi.fn(), dir: "" }));
vi.mock("@/memory/vector_store", () => ({
  VectorStore: class {
    load = h.load;
    getDocumentsByTimeRange = h.docs;
  },
}));
vi.mock("@/model/providers/provider", () => ({ getLLMProvider: () => ({ chat: h.chat }) }));
vi.mock("@/utils/workspace", () => ({ getProfile: () => ({ profile: { name: "Asha Rao" } }) }));
vi.mock("@/utils/paths", () => ({
  get REPORTS_DIR() {
    return h.dir;
  },
}));

import { generateWeeklyReport, summarizeActivities } from "@/jobs/weekly_report";
import type { Document } from "@/memory/vector_store/types";

h.dir = fs.mkdtempSync(path.join(os.tmpdir(), "reports-"));
afterAll(() => fs.rmSync(h.dir, { recursive: true }));

const doc = (source: string, rawData: string, occurredAt: string) =>
  ({ id: rawData, content: rawData, metadata: { source, rawData }, occurredAt }) as unknown as Document;
const run = doc("mcp:strava:activities", "Run BMM (ID: 1) — 42.02 km on 12/5/2026", "2026-12-05T00:00:00.000Z");
const since = new Date("2026-12-01T00:00:00Z");

describe("summarizeActivities", () => {
  it("keeps the details of activities synced as text", () => {
    expect(summarizeActivities([run], since)).toContain("- [2026-12-05] Run BMM — 42.02 km");
  });

  it("formats JSON items, oldest first and once each", () => {
    const item = (name: string, start_date: string) => doc("mcp:strava:activities", JSON.stringify({ id: name, name, distance: 5000, start_date }), start_date);
    const late = item("Late", "2026-12-06T05:00:00Z");
    const out = summarizeActivities([late, item("Early", "2026-12-02T05:00:00Z"), late], since);
    expect(out.match(/5\.00km/g)).toHaveLength(2);
    expect(out.indexOf("Early")).toBeLessThan(out.indexOf("Late"));
  });

  it("leaves out what is older or has no date", () => {
    expect(summarizeActivities([{ ...run, occurredAt: "2026-11-01T00:00:00Z" }, { ...run, occurredAt: undefined }], since)).toBe("");
  });
});

describe("generateWeeklyReport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.chat.mockResolvedValue({ content: "# Week" });
  });

  it("says so when nothing happened, without asking the model", async () => {
    h.docs.mockResolvedValue([]);
    expect(await generateWeeklyReport()).toContain("No activity was synced");
    expect(h.chat).not.toHaveBeenCalled();
  });

  it("gives the model the real activities and the owner's name", async () => {
    h.docs.mockResolvedValue([{ ...run, occurredAt: new Date().toISOString() }]);
    expect(await generateWeeklyReport()).toBe("# Week");
    const prompt = h.chat.mock.calls[0][0][0].content;
    expect(prompt).toContain("42.02 km");
    expect(prompt).toContain("Asha");
    expect(prompt).not.toContain("{{");
  });

  it("fails instead of reporting an empty week when memory can't be read", async () => {
    h.docs.mockRejectedValue(new Error("database down"));
    await expect(generateWeeklyReport()).rejects.toThrow("database down");
    expect(h.chat).not.toHaveBeenCalled();
  });
});
