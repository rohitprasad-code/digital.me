import { embedQuery, getEmbeddingProvider } from "../../../model/providers/embeddings";
import { v4 as uuidv4 } from "uuid";
import crypto from "crypto";
import postgres from "postgres";
import { Document, VectorSearchFilter, HallucinationLog, RESERVED_FILTER_KEYS, occurredRange } from "../types";
import { logger } from "../../../utils/logger";

let sql: postgres.Sql;

// Indexes load() creates on document_chunks; all present means setup can be skipped.
const SCHEMA_INDEXES = [
  "document_chunks_content_hash_idx",
  "document_chunks_embedding_idx",
  "document_chunks_metadata_idx",
  "document_chunks_occurred_at_idx",
  "document_chunks_content_fts_idx",
];

function getDb() {
  if (!sql) {
    const dbUrl = (process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, "");
    sql = postgres(dbUrl, {
      // Neon needs TLS; a local Postgres (tests, CI service) has none.
      ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl) ? false : "require",
      max: 10,
      // Seconds an idle connection stays open. Reconnecting to a remote
      // database (TLS) costs about a second, and visitors to a personal site
      // arrive minutes apart, so keep connections longer than a 15 s burst.
      idle_timeout: Number(process.env.DB_IDLE_TIMEOUT_S) || 240,
      onnotice: (n) => {
        if (n.message && !n.message.includes("already exists") && !n.message.includes("skipping")) {
          logger.log(`DB /notice: ${n.message}`);
        }
      },
    });
  }
  return sql;
}

/**
 * Hybrid search knobs, read per call so an eval can change them:
 *  - RRF_K: the k in 1/(k + rank) (default 60).
 *  - HYBRID_VECTOR_CANDIDATES / HYBRID_TEXT_CANDIDATES: how many results
 *    each list contributes before fusion (default 4 x limit).
 *  - SEARCH_MODE: "hybrid" (default), "vector" or "text" sets the other
 *    list's candidates to 0, so the same query measures each side alone.
 */
export function hybridSettings(limit: number): { k: number; vectorCandidates: number; textCandidates: number } {
  const num = (name: string, fallback: number) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v >= 0 && process.env[name] !== "" && process.env[name] !== undefined ? v : fallback;
  };
  const mode = process.env.SEARCH_MODE ?? "hybrid";
  return {
    k: num("RRF_K", 60),
    vectorCandidates: mode === "text" ? 0 : num("HYBRID_VECTOR_CANDIDATES", limit * 4),
    textCandidates: mode === "vector" ? 0 : num("HYBRID_TEXT_CANDIDATES", limit * 4),
  };
}

export class PostgresVectorStore {
  constructor() {}

  async getAllDocuments(): Promise<Document[]> {
    const db = getDb();
    try {
      const rows =
        await db`SELECT id, file_path, content, metadata, last_updated_at, occurred_at FROM document_chunks`;
      return rows.map((row) => ({
        id: row.id,
        filePath: row.file_path,
        content: row.content,
        metadata:
          typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata,
        lastUpdatedAt: row.last_updated_at,
        occurredAt: row.occurred_at,
      }));
    } catch (e) {
      console.error("Failed to get all documents:", e);
      return [];
    }
  }

  setDocuments() {
    console.warn(
      "setDocuments is deprecated for Neon Postgres. Use deleteDocuments or addDocument instead.",
    );
  }

  async deleteDocuments(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = getDb();
    try {
      await db`DELETE FROM document_chunks WHERE id IN ${db(ids)}`;
    } catch (e) {
      console.error("Failed to delete documents:", e);
    }
  }

  async deleteStaleDocuments(daysStale: number): Promise<number> {
    const db = getDb();
    try {
      const result = await db`
        DELETE FROM document_chunks 
        WHERE last_updated_at < NOW() - (${daysStale} * INTERVAL '1 day')
        RETURNING id
      `;
      return result.length;
    } catch (e) {
      console.error("Failed to delete stale documents:", e);
      return 0;
    }
  }

  async addDocumentsWithEmbeddings(
    documents: {
      content: string;
      embedding: number[];
      metadata: Record<string, unknown>;
    }[],
  ): Promise<Document[]> {
    if (documents.length === 0) return [];
    const db = getDb();

    const preparedDocs = documents.map((doc) => {
      const id = uuidv4();
      const contentHash =
        (doc.metadata._contentHash as string) ||
        crypto.createHash("sha256").update(doc.content).digest("hex");

      const metadata: Record<string, unknown> = {
        ...doc.metadata,
        _contentHash: contentHash,
      };

      let filePath = "unknown";
      const source = metadata.source as string;
      if (source) {
        if (["github", "linkedin", "strava"].includes(source.toLowerCase())) {
          filePath = `api://${source.toLowerCase()}/${metadata.type || "data"}`;
        } else {
          filePath = `file://${source}`;
        }
      } else {
        filePath =
          (metadata.filePath as string) ||
          (metadata.path as string) ||
          "unknown";
      }

      const occurredAtVal = metadata.occurredAt
        ? new Date(metadata.occurredAt as string | Date)
        : new Date();

      return {
        id,
        filePath,
        content: doc.content,
        metadata,
        embedding: doc.embedding,
        occurredAt: occurredAtVal,
      };
    });

    try {
      await db`
        INSERT INTO document_chunks
        ${db(
          preparedDocs.map((doc) => ({
            id: doc.id,
            file_path: doc.filePath,
            content: doc.content,
            // A plain object: the driver encodes jsonb itself. JSON.stringify() here
            // got encoded a second time, storing a JSON *string*, so every
            // metadata->>'x' filter returned NULL (category search found nothing)
            // and the unique _contentHash index never fired.
            metadata: doc.metadata as postgres.JSONValue,
            embedding: JSON.stringify(doc.embedding),
            occurred_at: doc.occurredAt.toISOString(),
          })),
          "id", "file_path", "content", "metadata", "embedding", "occurred_at",
        )}
        ON CONFLICT ((metadata->>'_contentHash')) 
        DO UPDATE SET last_updated_at = NOW(), occurred_at = EXCLUDED.occurred_at
      `;
    } catch (error) {
      // Rethrow: returning the documents as if stored let the pipeline cache
      // them and even replace their older versions, deleting data that was
      // never replaced. Both pipeline callers catch and count the failure.
      console.error("Failed to insert batch of documents into Neon:", error);
      throw error;
    }

    return preparedDocs.map((d) => ({
      id: d.id,
      filePath: d.filePath,
      content: d.content,
      metadata: d.metadata,
      lastUpdatedAt: new Date(),
      occurredAt: d.occurredAt,
    }));
  }

  async addDocumentWithEmbedding(
    content: string,
    embedding: number[],
    metadata: Record<string, unknown> = {},
    _autoSave?: boolean,
  ): Promise<Document> {
    void _autoSave;
    const results = await this.addDocumentsWithEmbeddings([
      { content, embedding, metadata },
    ]);
    return results[0];
  }

  async addDocument(
    content: string,
    metadata: Record<string, unknown> = {},
    autoSave: boolean = true,
  ): Promise<Document> {
    const embeddingProvider = getEmbeddingProvider();
    const embedding = await embeddingProvider.embed(content);
    return this.addDocumentWithEmbedding(
      content,
      embedding,
      metadata,
      autoSave,
    );
  }

  private async pureVectorSearch(
    queryEmbedding: number[],
    limit: number,
    filter?: VectorSearchFilter,
  ): Promise<{ doc: Document; score: number }[]> {
    const db = getDb();

    const categoryVal = filter?.category
      ? Array.isArray(filter.category)
        ? filter.category
        : [filter.category]
      : null;
    const hasCategory = !!categoryVal;

    const excludeCategories =
      filter?.excludeCategory && filter.excludeCategory.length > 0
        ? filter.excludeCategory
        : null;
    const hasExclude = !!excludeCategories;

    const extraFilters: Record<string, unknown> = {};
    if (filter) {
      for (const [key, value] of Object.entries(filter)) {
        if (!RESERVED_FILTER_KEYS.has(key)) {
          extraFilters[key] = value;
        }
      }
    }
    const hasExtra = Object.keys(extraFilters).length > 0;
    const { after: occurredAfter, before: occurredBefore } = occurredRange(filter);
    // db.json sends a jsonb object. JSON.stringify(...)::jsonb arrived as a jsonb
    // *string*, so `metadata @> ...` never matched and every metadata filter
    // returned nothing.
    const extraFiltersJson = db.json(extraFilters as postgres.JSONValue);

    try {
      const rows = await db`
        SELECT 
          id, 
          file_path,
          content, 
          metadata, 
          last_updated_at,
          occurred_at,
          1 - (embedding <=> ${JSON.stringify(queryEmbedding)}::vector) AS score
        FROM document_chunks
        WHERE 
          (${hasCategory} = FALSE OR metadata->>'category' = ANY(${categoryVal}))
          AND (${hasExclude} = FALSE OR metadata->>'category' IS NULL OR NOT (metadata->>'category' = ANY(${excludeCategories})))
          AND (${hasExtra} = FALSE OR metadata @> ${extraFiltersJson})
          AND (${!hasCategory && !hasExclude} = FALSE OR metadata->>'category' IS NULL OR metadata->>'category' != 'system')
          AND (${occurredAfter}::timestamptz IS NULL OR occurred_at >= ${occurredAfter}::timestamptz)
          AND (${occurredBefore}::timestamptz IS NULL OR occurred_at <= ${occurredBefore}::timestamptz)
        ORDER BY embedding <=> ${JSON.stringify(queryEmbedding)}::vector
        LIMIT ${limit}
      `;

      return rows.map((row) => ({
        doc: {
          id: row.id,
          filePath: row.file_path,
          content: row.content,
          metadata: row.metadata,
          lastUpdatedAt: row.last_updated_at,
          occurredAt: row.occurred_at,
        },
        score: parseFloat(row.score),
      }));
    } catch (e) {
      console.error("Failed pure vector search:", e);
      return [];
    }
  }

  async search(
    query: string,
    limit: number = 3,
    filter?: VectorSearchFilter,
  ): Promise<{ doc: Document; score: number }[]> {
    const db = getDb();
    const queryEmbedding = await embedQuery(query);

    try {
      const cleanQuery = query.replace(/[^\w\s-]/g, " ").trim();
      // websearch_to_tsquery ANDs the words, so a whole question rarely
      // matches (4 of 43 eval questions): the text side mostly adds nothing.
      // OR-ing the words was measured and was worse (recall@10 0.75 -> 0.67:
      // common words pull in noise), so AND stays until there's a better
      // keyword query (e.g. names and dates only).
      if (!cleanQuery) {
        return this.pureVectorSearch(queryEmbedding, limit, filter);
      }

      const categoryVal = filter?.category
        ? Array.isArray(filter.category)
          ? filter.category
          : [filter.category]
        : null;
      const hasCategory = !!categoryVal;

      const excludeCategories =
        filter?.excludeCategory && filter.excludeCategory.length > 0
          ? filter.excludeCategory
          : null;
      const hasExclude = !!excludeCategories;

      const extraFilters: Record<string, unknown> = {};
      if (filter) {
        for (const [key, value] of Object.entries(filter)) {
          if (!RESERVED_FILTER_KEYS.has(key)) {
            extraFilters[key] = value;
          }
        }
      }
      const hasExtra = Object.keys(extraFilters).length > 0;
      const { after: occurredAfter, before: occurredBefore } = occurredRange(filter);
      // db.json sends a jsonb object (see pureVectorSearch).
      const extraFiltersJson = db.json(extraFilters as postgres.JSONValue);
      const { k, vectorCandidates, textCandidates } = hybridSettings(limit);

      // Hybrid search with Reciprocal Rank Fusion (RRF), in one round trip:
      //  1. vector_search: the limit*4 nearest chunks by cosine distance
      //     (`<=>`), numbered 1..n by row_number(). At ~100 rows the planner
      //     prefers a seq scan + top-N sort over the HNSW index (EXPLAIN:
      //     0.4 ms warm); the index takes over as the table grows.
      //  2. text_search: the limit*4 best full-text matches. `@@` filters to
      //     chunks containing the query terms (served by the GIN index on
      //     to_tsvector(content)); ts_rank_cd orders them by term density.
      //     websearch_to_tsquery accepts free text without syntax errors.
      //  Both share the same category/metadata filters, so neither list can
      //  smuggle in a chunk the other was told to exclude.
      //  3. Final SELECT: each chunk scores 1/(60+rank) per list it appears in
      //     (0 when absent). Ranks, not raw scores, are fused, so cosine and
      //     ts_rank never need to be on the same scale; k (default 60) damps
      //     the gap between rank 1 and rank 2. A chunk in both lists beats one that
      //     tops only one.
      const rows = await db`
        WITH vector_search AS (
          SELECT 
            id, 
            row_number() OVER (ORDER BY embedding <=> ${JSON.stringify(queryEmbedding)}::vector) AS rank
          FROM document_chunks
          WHERE 
            (${hasCategory} = FALSE OR metadata->>'category' = ANY(${categoryVal}))
            AND (${hasExclude} = FALSE OR metadata->>'category' IS NULL OR NOT (metadata->>'category' = ANY(${excludeCategories})))
            AND (${hasExtra} = FALSE OR metadata @> ${extraFiltersJson})
            AND (${!hasCategory && !hasExclude} = FALSE OR metadata->>'category' IS NULL OR metadata->>'category' != 'system')
            AND (${occurredAfter}::timestamptz IS NULL OR occurred_at >= ${occurredAfter}::timestamptz)
            AND (${occurredBefore}::timestamptz IS NULL OR occurred_at <= ${occurredBefore}::timestamptz)
          ORDER BY embedding <=> ${JSON.stringify(queryEmbedding)}::vector
          LIMIT ${vectorCandidates}
        ),
        text_search AS (
          SELECT 
            id, 
            row_number() OVER (ORDER BY ts_rank_cd(to_tsvector('english', content), websearch_to_tsquery('english', ${cleanQuery})) DESC) AS rank
          FROM document_chunks
          WHERE 
            (${hasCategory} = FALSE OR metadata->>'category' = ANY(${categoryVal}))
            AND (${hasExclude} = FALSE OR metadata->>'category' IS NULL OR NOT (metadata->>'category' = ANY(${excludeCategories})))
            AND (${hasExtra} = FALSE OR metadata @> ${extraFiltersJson})
            AND (${!hasCategory && !hasExclude} = FALSE OR metadata->>'category' IS NULL OR metadata->>'category' != 'system')
            AND (${occurredAfter}::timestamptz IS NULL OR occurred_at >= ${occurredAfter}::timestamptz)
            AND (${occurredBefore}::timestamptz IS NULL OR occurred_at <= ${occurredBefore}::timestamptz)
            AND to_tsvector('english', content) @@ websearch_to_tsquery('english', ${cleanQuery})
          ORDER BY ts_rank_cd(to_tsvector('english', content), websearch_to_tsquery('english', ${cleanQuery})) DESC
          LIMIT ${textCandidates}
        )
        SELECT 
          dc.id, 
          dc.file_path, 
          dc.content, 
          dc.metadata, 
          dc.last_updated_at,
          dc.occurred_at,
          COALESCE(1.0 / (${k}::float + vs.rank), 0.0) + COALESCE(1.0 / (${k}::float + ts.rank), 0.0) AS score
        FROM document_chunks dc
        LEFT JOIN vector_search vs ON dc.id = vs.id
        LEFT JOIN text_search ts ON dc.id = ts.id
        WHERE vs.id IS NOT NULL OR ts.id IS NOT NULL
        ORDER BY score DESC
        LIMIT ${limit}
      `;

      return rows.map((row) => ({
        doc: {
          id: row.id,
          filePath: row.file_path,
          content: row.content,
          metadata:
            typeof row.metadata === "string"
              ? JSON.parse(row.metadata)
              : row.metadata,
          lastUpdatedAt: row.last_updated_at,
          occurredAt: row.occurred_at,
        },
        score: parseFloat(row.score),
      }));
    } catch (error) {
      console.warn(
        "Hybrid search (RRF) failed, falling back to vector search:",
        error,
      );
      return this.pureVectorSearch(queryEmbedding, limit, filter);
    }
  }

  async save(): Promise<void> {
    // No-op for Postgres
  }

  async load(): Promise<void> {
    const db = getDb();
    logger.log("DB /init");
    // Every start after the first finds the schema in place. One catalog query
    // confirms it, instead of an embedding call (to learn the vector size) and
    // ten setup statements, each a round trip to the database.
    try {
      const [s] = await db`
        SELECT
          (SELECT format_type(atttypid, atttypmod) FROM pg_attribute
            WHERE attrelid = to_regclass('document_chunks') AND attname = 'embedding') AS embedding_type,
          (SELECT count(*)::int FROM pg_indexes WHERE tablename = 'document_chunks'
            AND indexname IN ${db(SCHEMA_INDEXES)}) AS indexes,
          EXISTS (SELECT 1 FROM information_schema.columns
            WHERE table_name = 'hallucination_logs' AND column_name = 'proposed_correction') AS logs_ready`;
      if (s?.embedding_type && s.indexes === SCHEMA_INDEXES.length && s.logs_ready) {
        logger.log(`DB /ready: existing schema (${s.embedding_type})`);
        return;
      }
    } catch {
      // Fall through to the full setup.
    }
    try {
      let dimension = 768;
      try {
        const embeddingProvider = getEmbeddingProvider();
        const testVector = await embeddingProvider.embed(
          "dimension_detection_ping",
        );
        if (testVector && testVector.length > 0) {
          dimension = testVector.length;
        }
      } catch (err) {
        console.warn(
          "Failed to auto-detect embedding dimensions, falling back to default (768):",
          err,
        );
      }

      await db`CREATE EXTENSION IF NOT EXISTS vector;`;

      // Use unsafe raw query because the dimension parameter must be interpolated structurally
      await db.unsafe(`
        CREATE TABLE IF NOT EXISTS document_chunks (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          file_path TEXT NOT NULL DEFAULT 'unknown',
          content TEXT NOT NULL,
          metadata JSONB NOT NULL DEFAULT '{}',
          embedding VECTOR(${dimension}),
          last_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // Create hallucination logs table
      await db`
        CREATE TABLE IF NOT EXISTS hallucination_logs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          query TEXT NOT NULL,
          response TEXT NOT NULL,
          is_safe BOOLEAN NOT NULL,
          feedback TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          corrected BOOLEAN DEFAULT FALSE
        );
      `;

      await db`ALTER TABLE hallucination_logs ADD COLUMN IF NOT EXISTS proposed_correction TEXT`;
      await db`CREATE UNIQUE INDEX IF NOT EXISTS document_chunks_content_hash_idx ON document_chunks ((metadata->>'_contentHash'));`;
      await db`CREATE INDEX IF NOT EXISTS document_chunks_embedding_idx ON document_chunks USING hnsw (embedding vector_cosine_ops);`;
      await db`CREATE INDEX IF NOT EXISTS document_chunks_metadata_idx ON document_chunks USING GIN (metadata);`;
      await db`CREATE INDEX IF NOT EXISTS document_chunks_occurred_at_idx ON document_chunks (occurred_at DESC);`;
      await db`CREATE INDEX IF NOT EXISTS document_chunks_content_fts_idx ON document_chunks USING gin(to_tsvector('english', content));`;
      logger.log("DB /ready");
    } catch (error) {
      console.error("Failed to initialize database schema:", error);
    }
  }

  async logHallucination(
    query: string,
    response: string,
    isSafe: boolean,
    feedback?: string,
  ): Promise<void> {
    const db = getDb();
    try {
      await db`
        INSERT INTO hallucination_logs (query, response, is_safe, feedback)
        VALUES (${query}, ${response}, ${isSafe}, ${feedback || null})
      `;
    } catch (error) {
      console.error(
        "Failed to log hallucination check to Neon Postgres:",
        error,
      );
    }
  }

  async getHallucinations(): Promise<HallucinationLog[]> {
    const db = getDb();
    try {
      const rows = await db`
        SELECT id, query, response, is_safe as "isSafe", feedback, created_at as "createdAt", corrected,
          proposed_correction as "proposedCorrection"
        FROM hallucination_logs
        ORDER BY created_at DESC
      `;
      return rows.map((row) => ({
        id: row.id,
        query: row.query,
        response: row.response,
        isSafe: row.isSafe,
        feedback: row.feedback,
        createdAt: row.createdAt
          ? new Date(row.createdAt).toISOString()
          : new Date().toISOString(),
        corrected: !!row.corrected,
        proposedCorrection: row.proposedCorrection ?? null,
      }));
    } catch (e) {
      console.error(
        "Failed to fetch hallucination logs from Neon Postgres:",
        e,
      );
      return [];
    }
  }

  async saveCorrectionDraft(id: string, draft: string): Promise<void> {
    const db = getDb();
    try {
      await db`UPDATE hallucination_logs SET proposed_correction = ${draft} WHERE id = ${id}`;
    } catch (error) {
      console.error("Failed to save correction draft in Neon Postgres:", error);
    }
  }

  async markHallucinationCorrected(id: string): Promise<void> {
    const db = getDb();
    try {
      await db`
        UPDATE hallucination_logs
        SET corrected = TRUE
        WHERE id = ${id}
      `;
    } catch (error) {
      console.error(
        "Failed to mark hallucination corrected in Neon Postgres:",
        error,
      );
    }
  }

  async getDocumentsByTimeRange(
    startDate: Date,
    endDate: Date,
    sourcePrefix?: string,
  ): Promise<Document[]> {
    const db = getDb();
    try {
      const hasPrefix = !!sourcePrefix;
      const prefixLike = sourcePrefix ? `${sourcePrefix}%` : "";
      const rows = await db`
        SELECT id, file_path, content, metadata, last_updated_at, occurred_at 
        FROM document_chunks 
        WHERE occurred_at >= ${startDate} AND occurred_at <= ${endDate}
          AND (${hasPrefix} = FALSE OR metadata->>'source' LIKE ${prefixLike})
      `;
      return rows.map((row) => ({
        id: row.id,
        filePath: row.file_path,
        content: row.content,
        metadata:
          typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata,
        lastUpdatedAt: row.last_updated_at,
        occurredAt: row.occurred_at,
      }));
    } catch (error) {
      console.error(
        "Failed to get documents by time range from Postgres:",
        error,
      );
      return [];
    }
  }

  async clear(): Promise<void> {
    const db = getDb();
    try {
      await db`TRUNCATE TABLE document_chunks;`;
      await db`TRUNCATE TABLE hallucination_logs;`;
      console.log("Vector store cleared.");
    } catch (error) {
      console.error("Failed to clear vector store:", error);
    }
  }

  async close(): Promise<void> {
    if (sql) {
      await sql.end();
      sql = undefined as unknown as postgres.Sql;
      console.log("Neon Postgres Vector Store connection pool ended.");
    }
  }
}
