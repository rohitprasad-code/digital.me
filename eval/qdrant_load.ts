/**
 * Copies every chunk, with its stored vector, from Postgres (DATABASE_URL)
 * into Qdrant (QDRANT_URL), so the retrieval eval can run on the same data:
 *   npx tsx -r dotenv/config eval/qdrant_load.ts dotenv_config_path=.env.local
 *   VECTOR_STORE=qdrant npx tsx -r dotenv/config eval/retrieval.ts dotenv_config_path=.env.local --name qdrant
 * Postgres is only read.
 */
import postgres from "postgres";
import { QdrantVectorStore } from "../memory/vector_store/provider/qdrant";

async function main() {
  const db = postgres((process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, ""), { max: 1 });
  const rows = await db`SELECT content, metadata, occurred_at, embedding::text AS e FROM document_chunks WHERE embedding IS NOT NULL`;
  await db.end();
  const store = new QdrantVectorStore();
  await store.clear();
  const t0 = Date.now();
  await store.addDocumentsWithEmbeddings(
    rows.map((r) => ({
      content: r.content as string,
      embedding: JSON.parse(r.e as string) as number[],
      metadata: { ...(r.metadata as Record<string, unknown>), occurredAt: (r.occurred_at as Date).toISOString() },
    })),
  );
  console.log(`loaded ${rows.length} chunks into Qdrant in ${Date.now() - t0} ms; now ${(await store.getAllDocuments()).length}`);
}

main().then(() => process.exit(0));
