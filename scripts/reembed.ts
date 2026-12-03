/**
 * Re-embeds every row whose `_embeddedBy` isn't the configured embedding
 * model, so all stored vectors share one space with the query vectors.
 *   npx tsx -r dotenv/config scripts/reembed.ts dotenv_config_path=.env.local [--dry-run]
 */
import postgres from "postgres";
import { embeddingModelId, getEmbeddingProvider } from "../model/providers/embeddings";
import { EMBED_BATCH } from "../jobs/embedding_pipeline";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const model = embeddingModelId();
  const db = postgres((process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, ""));
  const rows = await db<{ id: string; content: string; tag: string | null }[]>`
    SELECT id, content, metadata->>'_embeddedBy' AS tag FROM document_chunks
    WHERE metadata->>'_embeddedBy' IS DISTINCT FROM ${model}`;
  const byTag = rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.tag ?? "none"]: (m[r.tag ?? "none"] ?? 0) + 1 }), {});
  console.log(`${rows.length} rows not embedded by ${model}: ${JSON.stringify(byTag)}`);
  if (dryRun || rows.length === 0) return db.end();

  const embedder = getEmbeddingProvider();
  let done = 0;
  for (let i = 0; i < rows.length; i += EMBED_BATCH) {
    const batch = rows.slice(i, i + EMBED_BATCH);
    const vectors = await embedder.embedBatch!(batch.map((r) => r.content));
    for (const [j, r] of batch.entries()) {
      await db`
        UPDATE document_chunks
        SET embedding = ${JSON.stringify(vectors[j])}::vector,
            metadata = metadata || jsonb_build_object('_embeddedBy', ${model}::text)
        WHERE id = ${r.id}`;
    }
    done += batch.length;
    console.log(`re-embedded ${done}/${rows.length}`);
  }
  await db.end();
}

main().then(() => process.exit(0));
