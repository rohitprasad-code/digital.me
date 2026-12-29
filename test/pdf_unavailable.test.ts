import { describe, expect, it, vi } from "vitest";

// What a phone does: the PDF library's native module can't be loaded.
vi.mock("pdf-parse", () => {
  throw new Error("Failed to load native binding");
});

describe("on a device without PDF support", () => {
  it("still loads everything that can reach the PDF parser", async () => {
    const { SUPPORTED_EXTENSIONS } = await import("../memory/knowledge");
    expect(SUPPORTED_EXTENSIONS).toContain(".pdf");
  });

  it("says an uploaded PDF can't be read, instead of reporting success", async () => {
    const { ingestNow } = await import("../memory/knowledge");
    await expect(ingestNow("notes.pdf")).rejects.toThrow("This device can't read PDFs");
  });
});
