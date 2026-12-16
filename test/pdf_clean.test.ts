import { describe, it, expect } from "vitest";
import { existsSync } from "fs";
import path from "path";

// The owner's own resume, when this checkout has one; a fresh clone or CI has none.
const resume = [path.join(process.env.WORKSPACE_DIR || "workspace", "knowledge", "resume.pdf"), "public/documents/resume.pdf"].find(existsSync);
import { cleanPdfText } from "../memory/data_processing/parsers/pdf_parser";

describe("cleanPdfText", () => {
  it("joins words split across lines", () => {
    expect(cleanPdfText("into the moni-\ntoring application")).toBe("into the monitoring application");
    expect(cleanPdfText("a improve-\nment in accessibility")).toBe("a improvement in accessibility");
  });
  it("keeps real hyphens", () => {
    expect(cleanPdfText("Scikit-learn, Open-CV\nB2B-\nB2C")).toBe("Scikit-learn, Open-CV\nB2B-\nB2C");
  });
  it("drops page markers", () => {
    expect(cleanPdfText("last line\n\n-- 1 of 1 --\n")).toBe("last line");
  });
});

describe("pdfText", () => {
  it.skipIf(!resume)("keeps the resume's links next to their text", async () => {
    const { readFile } = await import("fs/promises");
    const { pdfText } = await import("../memory/data_processing/parsers/pdf_parser");
    const text = await pdfText(await readFile(resume!));
    expect(text).toContain("[Github-Link](https://github.com/rohitprasad-code/covid19-xray-detection)");
    expect(text).toContain("monitoring application"); // no line-break hyphen
    expect(text).not.toMatch(/-- \d+ of \d+ --/);
  });
});
