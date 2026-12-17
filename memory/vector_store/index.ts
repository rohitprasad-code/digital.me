import { withSpan } from "../../utils/tracing";
import { redact } from "../../utils/redact";
import { rerank, rerankCandidates } from "../retrieval/rerank";
import { Document, IVectorStore, VectorSearchFilter } from "./types";
import { PostgresVectorStore } from "./provider/postgres";
import { JsonVectorStore } from "./provider/json";
import { QdrantVectorStore } from "./provider/qdrant";
import { logger } from "../../utils/logger";
import { canSee, visibilityOf, type Viewer } from "../visibility";

/** Most candidates fetched while looking past chunks the viewer can't see. */
const MAX_VISIBILITY_FETCH = 320;

export * from "./types";

/**
 * Automatically routes vector processing sequentially through Neon Postgres or the graceful Local JSON file-store
 * depending entirely on whether the .env.local DATABASE_URL has been supplied.
 */
export class VectorStore implements IVectorStore {
  private store: IVectorStore;

  constructor(storageFile?: string) {
    if (process.env.VECTOR_STORE === "qdrant") {
      this.store = new QdrantVectorStore();
    } else if (process.env.DATABASE_URL) {
      this.store = new PostgresVectorStore();
    } else {
      this.store = new JsonVectorStore(storageFile);
    }
  }

  async getAllDocuments() {
    logger.log("DB /select");
    const docs = await this.store.getAllDocuments();
    logger.log("DB /output");
    return docs;
  }
  setDocuments(docs: Document[]) {
    if (this.store.setDocuments) this.store.setDocuments(docs);
  }
  async deleteDocuments(ids: string[]) {
    logger.log("DB /delete");
    const res = await this.store.deleteDocuments(ids);
    logger.log("DB /output");
    return res;
  }
  async deleteStaleDocuments(daysStale: number) {
    logger.log("DB /delete");
    const count = await this.store.deleteStaleDocuments(daysStale);
    logger.log("DB /output");
    return count;
  }
  async addDocumentsWithEmbeddings(
    documents: {
      content: string;
      embedding: number[];
      metadata: Record<string, unknown>;
    }[],
  ) {
    logger.log("DB /insert");
    let results;
    if (this.store.addDocumentsWithEmbeddings) {
      results = await this.store.addDocumentsWithEmbeddings(documents);
    } else {
      results = [];
      for (const doc of documents) {
        const res = await this.store.addDocumentWithEmbedding(
          doc.content,
          doc.embedding,
          doc.metadata,
        );
        results.push(res);
      }
    }
    logger.log("DB /output");
    return results;
  }

  async addDocumentWithEmbedding(
    c: string,
    e: number[],
    m?: Record<string, unknown>,
    autoSave?: boolean,
  ) {
    logger.log("DB /insert");
    const res = await this.store.addDocumentWithEmbedding(c, e, m, autoSave);
    logger.log("DB /output");
    return res;
  }
  async addDocument(
    c: string,
    m?: Record<string, unknown>,
    autoSave?: boolean,
  ) {
    logger.log("DB /insert");
    const res = await this.store.addDocument(c, m, autoSave);
    logger.log("DB /output");
    return res;
  }
  async search(q: string, l?: number, filter?: VectorSearchFilter): ReturnType<IVectorStore["search"]> {
    logger.log("DB /select");
    const limit = l ?? 3;
    const candidates = rerankCandidates(limit);
    const viewer: Viewer = filter?.viewer ?? "public";
    const { viewer: _viewer, ...storeFilter } = filter ?? {};
    void _viewer;
    const want = candidates ?? limit;
    const results = await withSpan("vector.search", { "retrieval.k": want, "retrieval.category": [filter?.category ?? "all"].flat().join(","), "retrieval.viewer": viewer }, async (span) => {
      // Filter exactly by visibility here, so every backend enforces the same
      // rule. When hidden chunks crowd the top results, fetch more rather than
      // return fewer.
      let fetchN = want;
      let out: Awaited<ReturnType<IVectorStore["search"]>> = [];
      let hidden = 0;
      for (;;) {
        const raw = await this.store.search(q, fetchN, storeFilter);
        out = raw.filter((r) => canSee(viewer, visibilityOf(r.doc.metadata ?? {})));
        hidden = raw.length - out.length;
        if (out.length >= want || raw.length < fetchN || fetchN >= MAX_VISIBILITY_FETCH) break;
        fetchN = Math.min(fetchN * 4, MAX_VISIBILITY_FETCH);
      }
      out = out.slice(0, want);
      span.set({
        "retrieval.hidden": hidden,
        "retrieval.found": out.length,
        "retrieval.ids": out.map((r) => r.doc.id ?? "?").join(","),
        "retrieval.scores": out.map((r) => r.score.toFixed(3)).join(","),
      });
      return out;
    });
    logger.log("DB /output");
    if (candidates === null || results.length === 0) return results;
    logger.log("Rerank /score");
    const reranked = await withSpan("rerank", { "rerank.candidates": results.length, "rerank.top_k": limit, "openinference.span.kind": "RERANKER" }, async (span) => {
      const out = await rerank(q, results, limit);
      span.set({ "rerank.top_score": out[0]?.score, "rerank.kept_ids": out.map((r) => r.doc.id ?? "?").join(",") });
      return out;
    });
    logger.log("Rerank /output");
    return reranked;
  }
  async save() {
    return this.store.save();
  }
  async load() {
    return this.store.load();
  }
  async clear() {
    logger.log("DB /delete");
    const res = await this.store.clear();
    logger.log("DB /output");
    return res;
  }
  async logHallucination(
    query: string,
    response: string,
    isSafe: boolean,
    feedback?: string,
  ) {
    logger.log("DB /insert");
    // These rows keep a visitor's question for review; contact details and
    // keys in it are redacted first, whichever store holds them.
    const res = await this.store.logHallucination(
      redact(query),
      redact(response),
      isSafe,
      feedback && redact(feedback),
    );
    logger.log("DB /output");
    return res;
  }
  async getHallucinations() {
    logger.log("DB /select");
    const logs = await this.store.getHallucinations();
    logger.log("DB /output");
    return logs;
  }
  async saveCorrectionDraft(id: string, draft: string) {
    logger.log("DB /update");
    const res = await this.store.saveCorrectionDraft(id, draft);
    logger.log("DB /output");
    return res;
  }
  async markHallucinationCorrected(id: string) {
    logger.log("DB /update");
    const res = await this.store.markHallucinationCorrected(id);
    logger.log("DB /output");
    return res;
  }
  async getDocumentsByTimeRange(
    startDate: Date,
    endDate: Date,
    sourcePrefix?: string,
  ) {
    logger.log("DB /select");
    const docs = await this.store.getDocumentsByTimeRange(
      startDate,
      endDate,
      sourcePrefix,
    );
    logger.log("DB /output");
    return docs;
  }
  async close() {
    if (this.store.close) {
      await this.store.close();
    }
  }
}
