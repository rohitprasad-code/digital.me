import fs from "fs/promises";
import path from "path";
import { log } from "../../../utils/logger";
import { EmbeddingPipeline } from "../../../jobs/embedding_pipeline";
import { processDocument } from "../index";
import { ingestDocument } from "../document_ingest";

export class TextParser {
  static async parse(
    filePath: string,
    role: string,
    pipeline: EmbeddingPipeline,
  ) {
    try {
      const filename = path.basename(filePath);
      const content = await fs.readFile(filePath, "utf-8");

      // Prose (notes, markdown): typed extraction via the doc-type registry.
      if (role === "unstructured") {
        await ingestDocument(content, filename, pipeline);
        return;
      }

      // Code and non-JSON structured files (.ts, .csv): chunk only.
      const chunks = processDocument(content, filename);
      for (const chunk of chunks) {
        if (chunk.content.trim().length > 0) {
          await pipeline.syncDocument(chunk.content, {
            source: filename,
            type: role === "code" ? "code" : "document",
            fallback: false,
            ...chunk.metadata,
          });
        }
      }

      log.success(
        `Ingested ${filename} via structure-aware chunking (${chunks.length} chunks)`,
      );
    } catch (error) {
      log.error(
        `Error processing generic text ${filePath}`,
        error instanceof Error ? error.message : "Unknown error",
      );
    }
  }
}
