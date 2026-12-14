import { describe, it, expect } from "vitest";
import { checkCitations, stripCitations } from "../model/middleware/citations";

describe("checkCitations", () => {
  it("keeps valid ids and drops invented ones", () => {
    const r = checkCitations("I work at TCS [c1]. I led a team of 40 [c9].", ["c1", "c2"]);
    expect(r.cited).toEqual(["c1"]);
    expect(r.invalid).toEqual(["c9"]);
    expect(r.text).toBe("I work at TCS [c1]. I led a team of 40.");
    expect(r.validRate).toBe(0.5);
  });

  it("flags factual sentences without a citation", () => {
    const r = checkCitations("I work at TCS in Pune [c1]. I ran 28.4 km on Sinhagad in June.", ["c1"]);
    expect(r.uncited).toEqual(["I ran 28.4 km on Sinhagad in June."]);
  });

  it("does not flag a short reply or a cited sentence", () => {
    expect(checkCitations("Hi there!", []).uncited).toEqual([]);
    expect(checkCitations("I have 24 public repositories on GitHub [c3].", ["c3"]).uncited).toEqual([]);
  });

  it("treats an answer with no citations as fully valid", () => {
    expect(checkCitations("I don't have that in my records.", ["c1"]).validRate).toBe(1);
  });

  it("strips markers for display", () => {
    expect(stripCitations("At TCS [c1]. Since 2024 [live].")).toBe("At TCS. Since 2024.");
  });
});
