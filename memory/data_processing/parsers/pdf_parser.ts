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
export class PdfParser {
  static async parse(filePath: string, pipeline: EmbeddingPipeline) {
    const filename = path.basename(filePath);
    try {
      const buffer = await fs.readFile(filePath);
      const parser = new PDFParse({ data: buffer });
      const { text } = await parser.getText();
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
