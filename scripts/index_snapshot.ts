/**
 * Saves every chunk's vector to a local file, and puts them back. Take one
 * before changing the embedding model: rolling back then takes seconds instead
 * of re-embedding everything.
 *   npx tsx -r dotenv/config scripts/index_snapshot.ts save dotenv_config_path=.env.local
 *   npx tsx -r dotenv/config scripts/index_snapshot.ts restore <file> [--apply] dotenv_config_path=.env.local
 * Restore only rehearses (and rolls back) unless --apply is given. Chunks whose
 * text changed since the snapshot are left alone; the next sync re-embeds them.
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { gunzipSync, gzipSync } from "zlib";
import postgres from "postgres";

interface Row { id: string; hash: string; by: string | null; embedding: string }

class Rehearsal extends Error {}

async function main() {
  const [cmd, file] = process.argv.slice(2);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = postgres(url, { max: 1, onnotice: () => {} });
  const started = Date.now();
  try {
    if (cmd === "save") {
      const rows = await db<Row[]>`
        SELECT id::text, md5(content) AS hash, metadata->>'_embeddedBy' AS by, embedding::text
        FROM document_chunks WHERE embedding IS NOT NULL`;
      const models = [...new Set(rows.map((r) => r.by))];
      const dir = path.join("data", "vector", "snapshots");
      mkdirSync(dir, { recursive: true });
      const out = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json.gz`);
      writeFileSync(out, gzipSync(JSON.stringify(rows)));
      console.log(`Saved ${rows.length} vector(s) from ${models.join(", ")} to ${out} in ${Date.now() - started} ms`);
    } else if (cmd === "restore" && file) {
      const apply = process.argv.includes("--apply");
      const rows = JSON.parse(gunzipSync(readFileSync(file)).toString()) as Row[];
      let changed = 0;
      await db
        .begin(async (trx) => {
          const tx = trx as unknown as postgres.Sql; // the type drops the call signature
          for (let i = 0; i < rows.length; i += 100) {
            const part = rows.slice(i, i + 100);
            const r = await tx`
              UPDATE document_chunks d
              SET embedding = s.embedding::vector,
                  metadata = jsonb_set(d.metadata::jsonb, '{_embeddedBy}', to_jsonb(s.by))
              FROM unnest(${part.map((x) => x.id)}::text[], ${part.map((x) => x.hash)}::text[],
                          ${part.map((x) => x.by ?? "")}::text[], ${part.map((x) => x.embedding)}::text[])
                AS s(id, hash, by, embedding)
              WHERE d.id::text = s.id AND md5(d.content) = s.hash`;
            changed += r.count;
          }
          if (!apply) throw new Rehearsal();
        })
        .catch((e) => {
          if (!(e instanceof Rehearsal)) throw e;
        });
      console.log(`${apply ? "Restored" : "Rehearsed (nothing changed)"}: ${changed} of ${rows.length} vector(s) in ${Date.now() - started} ms`);
      if (apply) console.log("Now set EMBEDDING_PROVIDER and its model back to the snapshot's, and restart.");
    } else {
      throw new Error("usage: index_snapshot.ts save | restore <file> [--apply]");
    }
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
