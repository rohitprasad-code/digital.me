import path from "path";
import { log } from "../utils/logger";
import { VectorStore } from "./vector_store/index";
import { EmbeddingPipeline } from "../jobs/embedding_pipeline";
import { determineFileRole } from "./data_processing/directory_crawler";
import { JsonParser } from "./data_processing/parsers/json_parser";
import { loadPdfLibrary, PdfParser } from "./data_processing/parsers/pdf_parser";
import { TextParser } from "./data_processing/parsers/text_parser";
import { HtmlParser } from "./data_processing/parsers/html_parser";

/**
 * Files a sync never embeds: app config read directly by the code, and the sample
 * profile, whose placeholder text ("I'm Your Name") would be stored as facts.
 */
export const CONFIG_FILES = new Set(["router_config.json", "me.example.json"]);

export const SUPPORTED_EXTENSIONS = [".pdf", ".md", ".txt", ".json", ".html", ".htm", ".csv", ".yaml", ".yml"];

/** Embeds one file with the parser for its type. Returns false when the type isn't supported. */
export async function ingestFile(filePath: string, pipeline: EmbeddingPipeline): Promise<boolean> {
  if (CONFIG_FILES.has(path.basename(filePath))) return false;
  const role = determineFileRole(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (role === "pdf") await PdfParser.parse(filePath, pipeline);
  else if (role === "structured" && ext === ".json") await JsonParser.parse(filePath, pipeline);
  else if (role === "html") await HtmlParser.parse(filePath, pipeline);
  else if (role === "code" || role === "unstructured" || role === "structured") await TextParser.parse(filePath, role, pipeline);
  else {
    log.warn(`Skipping unsupported file: ${filePath}`);
    return false;
  }
  return true;
}

/** Ingests a single file right away, outside a full sync (used after an upload or a link fetch). */
export async function ingestNow(filePath: string): Promise<boolean> {
  // The parser logs its errors and moves on; an upload should say it failed.
  if (determineFileRole(filePath) === "pdf") await loadPdfLibrary();
  const vectorStore = new VectorStore();
  await vectorStore.load();
  const ok = await ingestFile(filePath, new EmbeddingPipeline(vectorStore));
  await vectorStore.save();
  return ok;
}

/**
 * Deletes every chunk that came from a file. Parsers store the file's base
 * name as the source, so that is what is matched.
 */
export async function forgetFile(fileName: string): Promise<number> {
  const vectorStore = new VectorStore();
  await vectorStore.load();
  const ids = (await vectorStore.getAllDocuments())
    .filter((d) => d.metadata?.source === fileName)
    .map((d) => d.id);
  if (ids.length) {
    await vectorStore.deleteDocuments(ids);
    await vectorStore.save();
  }
  return ids.length;
}
