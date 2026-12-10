import { describe, it, expect } from "vitest";
import { parseDateRange } from "../memory/date_range";

const now = new Date("2026-12-11T10:00:00Z");
const r = (q: string) => {
  const x = parseDateRange(q, now);
  return x && [x.after.toISOString().slice(0, 10), x.before.toISOString().slice(0, 10)];
};

describe("parseDateRange", () => {
  it("reads a single day in several formats", () => {
    expect(r("What did you do on 15 August 2026?")).toEqual(["2026-08-15", "2026-08-15"]);
    expect(r("rides on Aug 15, 2026")).toEqual(["2026-08-15", "2026-08-15"]);
    expect(r("what about 2026-05-17")).toEqual(["2026-05-17", "2026-05-17"]);
    expect(r("on 3rd May")).toEqual(["2026-05-03", "2026-05-03"]);
  });
  it("reads whole months", () => {
    expect(r("How many weight training sessions did you do in January 2026?")).toEqual(["2026-01-01", "2026-01-31"]);
    expect(r("runs in February")).toEqual(["2026-02-01", "2026-02-28"]);
  });
  it("reads holidays", () => {
    expect(r("What did you do on New Year's Eve 2025?")).toEqual(["2025-12-31", "2025-12-31"]);
    expect(r("Christmas 2025")).toEqual(["2025-12-25", "2025-12-25"]);
  });
  it("reads relative ranges", () => {
    expect(r("Did you run yesterday?")).toEqual(["2026-12-10", "2026-12-10"]);
    expect(r("How far did you run last week?")).toEqual(["2026-12-04", "2026-12-11"]);
    expect(r("this month")).toEqual(["2026-12-01", "2026-12-11"]);
  });
  it("ignores questions without a usable date", () => {
    expect(r("How long have you been at TCS?")).toBeNull();
    expect(r("May I ask where you work?")).toBeNull();
    expect(r("What have you done since 2024?")).toBeNull();
    expect(r("When was your last run?")).toBeNull();
  });
  it("ends the day at 23:59:59.999 UTC", () => {
    expect(parseDateRange("on 15 August 2026", now)!.before.toISOString()).toBe("2026-08-15T23:59:59.999Z");
  });
});

import { MemoryRouter, MemoryType } from "../memory/router";
describe("router: dated activity questions", () => {
  const router = new MemoryRouter();
  it.each([
    ["What did you do on 15 August 2026?", MemoryType.DYNAMIC],
    ["How many weight training sessions did you do in January 2026?", MemoryType.DYNAMIC],
    ["What did you do on New Year's Eve 2025?", MemoryType.DYNAMIC],
    ["Walk me through your work history.", MemoryType.STATIC],
    ["Which of your repos was updated most recently?", MemoryType.STATIC],
    ["How long have you been at TCS?", MemoryType.STATIC],
  ])("%s", async (q, want) => {
    expect(await router.route(q)).toBe(want);
  });
});
