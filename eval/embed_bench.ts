/**
 * Embedding throughput: one call per chunk (how ingestion worked) vs one call
 * per EMBED_BATCH chunks. Embeds in memory only; nothing is written.
 *   npx tsx -r dotenv/config eval/embed_bench.ts dotenv_config_path=.env.local
 */
import fs from "fs";
import { processDocument } from "../memory/data_processing";
import { OllamaEmbeddingProvider } from "../model/providers/ollama/client";
import { EMBED_BATCH } from "../jobs/embedding_pipeline";

const texts = ["README.md", "SECURITY.md", ...fs.readdirSync("docs").filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)]
  .filter((f) => fs.existsSync(f))
  .flatMap((f) => processDocument(fs.readFileSync(f, "utf-8"), f).map((c) => c.content))
  .filter((t) => t.trim());

const ollama = new OllamaEmbeddingProvider();

async function time(label: string, fn: () => Promise<number[][]>) {
  const t0 = Date.now();
  const out = await fn();
  const ms = Date.now() - t0;
  console.log(`${label.padEnd(24)} ${ms} ms total · ${(ms / texts.length).toFixed(1)} ms/chunk · ${out.length} vectors`);
}

(async () => {
  console.log(`${texts.length} chunks, batch size ${EMBED_BATCH}`);
  await ollama.embed("warm up");
  for (let run = 1; run <= 2; run++) {
    await time(`one call per chunk #${run}`, async () => {
      const out: number[][] = [];
      for (const t of texts) out.push(await ollama.embed(t));
      return out;
    });
    await time(`batches of ${EMBED_BATCH} #${run}`, async () => {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH) out.push(...(await ollama.embedBatch(texts.slice(i, i + EMBED_BATCH))));
      return out;
    });
  }
})();
