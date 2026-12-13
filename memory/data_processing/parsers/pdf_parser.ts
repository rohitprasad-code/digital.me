import fs from "fs/promises";
import path from "path";
import { PDFParse } from "pdf-parse";
import { log } from "../../../utils/logger";
import { EmbeddingPipeline } from "../../../jobs/embedding_pipeline";
import { ingestDocument } from "../document_ingest";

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

/** The PDF's text, cleaned, with links written in as [text](url). */
export async function pdfText(buffer: Buffer): Promise<string> {
  // parseHyperlinks writes each link annotation into the text as
  // [text](url), so "Github-Link" keeps the repo it points to.
  const { text } = await new PDFParse({ data: buffer }).getText({ parseHyperlinks: true });
  return cleanPdfText(text);
}

export class PdfParser {
  static async parse(filePath: string, pipeline: EmbeddingPipeline) {
    const filename = path.basename(filePath);
    try {
      const buffer = await fs.readFile(filePath);
      const text = await pdfText(buffer);
      if (!text.trim()) {
        // Scanned PDFs are images; they would need OCR.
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
