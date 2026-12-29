import fs from "fs/promises";
import path from "path";
import { log } from "../../../utils/logger";
import { EmbeddingPipeline } from "../../../jobs/embedding_pipeline";
import { ingestDocument } from "../document_ingest";
import { hasTable, pageItems, readPage, reasonForVision, visionMode } from "../vision";

/**
 * Only turns a PDF into text. Working out what the document *is* (resume,
 * certificate, ...) and which structure to extract is the doc-type registry's
 * job (memory/doc_types), so any PDF dropped into public/ is handled.
 */
/**
 * Undoes what a PDF's line layout does to text: words split across lines
 * ("moni-\ntoring" → "monitoring") and the "-- 1 of 2 --" page markers
 * pdf-parse adds. A hyphen before a lowercase continuation is a line-break
 * hyphen far more often than a real compound in typeset text.
 */
export function cleanPdfText(text: string): string {
  return text
    .replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2")
    .replace(/^-- \d+ of \d+ --$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Loaded on first use, not at the top of the file: the library needs a native
 * graphics module that some devices (Android phones) lack, and only reading a
 * PDF should fail there, not every route that can reach this parser.
 */
export async function loadPdfLibrary(): Promise<typeof import("pdf-parse")> {
  try {
    return await import("pdf-parse");
  } catch (error) {
    log.warn("PDF library not available", error instanceof Error ? error.message : String(error));
    throw new Error("This device can't read PDFs. Add them from a computer that uses the same database.");
  }
}

/**
 * The PDF's text, cleaned, with links written in as [text](url). With VISION
 * on, pages with tables (or no text) are read as pictures instead.
 */
export async function pdfText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await loadPdfLibrary();
  const parser = new PDFParse({ data: buffer });
  // parseHyperlinks writes each link annotation into the text as
  // [text](url), so "Github-Link" keeps the repo it points to.
  const { text, pages } = await parser.getText({ parseHyperlinks: true });
  const mode = visionMode();
  if (mode === "off") return cleanPdfText(text);

  const out: string[] = [];
  for (const page of pages) {
    const table = hasTable(await pageItems(parser, page.num).catch(() => []));
    const reason = reasonForVision(page.text.trim().length, table, mode);
    out.push((reason && (await readPage(parser, page.num, page.text, reason))) || page.text);
  }
  return cleanPdfText(out.join("\n\n"));
}

export class PdfParser {
  static async parse(filePath: string, pipeline: EmbeddingPipeline) {
    const filename = path.basename(filePath);
    try {
      const buffer = await fs.readFile(filePath);
      const text = await pdfText(buffer);
      if (!text.trim()) {
        // Scanned PDFs are images; VISION=all reads them.
        log.warn(`${filename}: no text layer found (scanned PDF?), skipped`);
        return;
      }
      await ingestDocument(text, filename, pipeline);
    } catch (error) {
      log.error(
        `Error processing PDF ${filePath}`,
        error instanceof Error ? error.message : "Unknown error",
      );
    }
  }
}
