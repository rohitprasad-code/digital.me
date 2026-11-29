import fs from "fs/promises";
import path from "path";
import { log } from "../../../utils/logger";
import { EmbeddingPipeline } from "../../../jobs/embedding_pipeline";

// Keys that are config, not facts about the person.
const SKIP_KEYS = new Set(["system"]);

const label = (key: string) =>
  key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const isPrimitive = (v: unknown) =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/**
 * Turns a JSON value into readable text. Plain prose embeds better and costs
 * far fewer tokens than raw JSON punctuation.
 */
function toText(value: unknown): string {
  if (isPrimitive(value)) return String(value);
  if (Array.isArray(value)) {
    return value.every(isPrimitive)
      ? value.join(", ")
      : value.map((v) => `- ${toText(v)}`).join("\n");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .map(([k, v]) => `${label(k)}: ${toText(v)}`)
      .join(Array.isArray(value) ? "\n" : "; ");
  }
  return "";
}

export class JsonParser {
  static async parse(filePath: string, pipeline: EmbeddingPipeline) {
    const filename = path.basename(filePath);
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(await fs.readFile(filePath, "utf-8"));
    } catch (error) {
      log.error(
        "Error reading static JSON " + filePath,
        error instanceof Error ? error.message : "Unknown error",
      );
      return;
    }

    let synced = 0;
    for (const [key, value] of Object.entries(data)) {
      if (SKIP_KEYS.has(key) || value == null) continue;
      // One failing section must not stop the rest from being ingested.
      try {
        // Hash the section's own text (no rawSource): editing one section only
        // re-embeds that section, and format changes replace the old rows.
        await pipeline.syncDocument(`${label(key)}: ${toText(value)}`, {
          source: filename,
          type: key,
        });
        synced++;
      } catch (error) {
        log.error(
          `Error ingesting "${key}" from ${filename}`,
          error instanceof Error ? error.message : "Unknown error",
        );
      }
    }
    log.success(`Successfully ingested ${filename} (${synced} sections)`);
  }
}
