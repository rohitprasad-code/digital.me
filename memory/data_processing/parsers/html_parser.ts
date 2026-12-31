import fs from "fs/promises";
import path from "path";
import { log } from "../../../utils/logger";
import { EmbeddingPipeline } from "../../../jobs/embedding_pipeline";
import { processDocument } from "../index";
import { getLLMProvider } from "../../../model/providers/provider";
import { pageFacts, pageToMarkdown } from "./html_text";

export class HtmlParser {
  /**
   * Extracts structured data from HTML text using an LLM.
   */
  static async extractStructuredData(
    text: string,
    filename: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      const structuredData: Record<string, unknown> = { ...pageFacts(text) };

      const provider = getLLMProvider();
      const prompt = `
      Extract key entities and summaries from this HTML content.
      Return a VALID JSON object with: title, summary, topics, and key_entities.
      
      HTML Content:
      ${text.substring(0, 4000)}
      `;

      const response = await provider.chat(
        [{ role: "user", content: prompt }],
        { format: "json" },
      );

      try {
        const llmData = JSON.parse(response.content);
        return { ...structuredData, ...llmData };
      } catch {
        return structuredData;
      }
    } catch (error) {
      log.error(
        `Error extracting structured data from ${filename}`,
        error instanceof Error ? error.message : "Unknown error",
      );
      return null;
    }
  }

  static async parse(filePath: string, pipeline: EmbeddingPipeline) {
    try {
      const filename = path.basename(filePath);
      const htmlContent = await fs.readFile(filePath, "utf-8");

      const cleanText = pageToMarkdown(htmlContent);
      const chunks = processDocument(cleanText, filename);

      for (const chunk of chunks) {
        if (chunk.content.trim().length > 0) {
          await pipeline.syncDocument(chunk.content, {
            source: filename,
            type: "html_document",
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
        `Error processing HTML ${filePath}`,
        error instanceof Error ? error.message : "Unknown error",
      );
    }
  }
}
