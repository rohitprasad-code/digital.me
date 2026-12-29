import { describe, it, expect } from "vitest";
import { hasTable, inventedNumbers, linesToMask, reasonForVision, visionMode, type TextItem } from "../memory/data_processing/vision";

const row = (y: number, cells: [number, string][]): TextItem[] => cells.map(([x, str]) => ({ str, x, y, w: str.length * 6, h: 12 }));

describe("when a page is read as a picture", () => {
  it("is off by default and needs a key", () => {
    expect(visionMode({})).toBe("off");
    expect(visionMode({ VISION: "all" })).toBe("off");
    expect(visionMode({ VISION: "tables", GEMINI_API_KEY: "k" })).toBe("tables");
  });
  it("only for tables, and for scans when asked", () => {
    expect(reasonForVision(3000, false, "all")).toBeNull();
    expect(reasonForVision(3000, true, "tables")).toBe("table");
    expect(reasonForVision(0, false, "tables")).toBeNull();
    expect(reasonForVision(0, false, "all")).toBe("scan");
  });
});

describe("hasTable", () => {
  it("finds aligned columns, even with an empty cell", () => {
    expect(hasTable([
      ...row(10, [[0, "Subject"], [200, "Internal"], [300, "External"], [400, "Total"]]),
      ...row(30, [[0, "Systems"], [200, "27"], [300, "58"], [400, "85"]]),
      ...row(50, [[0, "Databases"], [200, "24"], [400, "24"]]),
    ])).toBe(true);
  });
  it("ignores a resume's label and value lines", () => {
    expect(hasTable([
      ...row(10, [[0, "Languages"], [200, "Java, SQL"]]), ...row(30, [[0, "Skills"], [200, "OOP"]]), ...row(50, [[0, "Libraries"], [200, "Numpy"]]),
    ])).toBe(false);
  });
});

describe("safety checks", () => {
  it("masks the whole line that holds a contact detail, even split in pieces", () => {
    const items = [...row(10, [[0, "Name"]]), ...row(40, [[0, "+91 98765"], [54, "43210"], [150, "City"]])];
    const boxes = linesToMask(items, ["+91 98765 43210"]);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].x).toBeLessThanOrEqual(0);
    expect(boxes[0].x + boxes[0].w).toBeGreaterThanOrEqual(174);
  });
  it("reports numbers that aren't on the page", () => {
    expect(inventedNumbers("| 27 | 1,250 | 99 |", "27 1250 58")).toEqual(["99"]);
  });
});
