import { QdrantClient } from "@qdrant/js-client-rest";
import crypto from "crypto";
import { getEmbeddingProvider } from "../../../model/providers/embeddings";
import {
  Document,
  VectorSearchFilter,
  HallucinationLog,
  RESERVED_FILTER_KEYS,
  occurredRange,
} from "../types";

/**
 * Qdrant implementation of IVectorStore (VECTOR_STORE=qdrant, QDRANT_URL).
 * Chunks live in one collection; the payload holds content, metadata and
 * timestamps (as epoch ms, so ranges are plain numeric filters). The
 * hallucination log is a second collection with a 1-dimensional dummy vector,
 * because every Qdrant point needs one.
 */
type Payload = {
  content: string;
  filePath: string;
  metadata: Record<string, unknown>;
  lastUpdatedAtMs: number;
  occurredAtMs: number;
};

type Condition = Record<string, unknown>;

/** Same content hash → same point id, so re-adding a chunk updates it instead of duplicating. */
export function pointIdFor(contentHash: string): string {
  const h = crypto.createHash("sha256").update(contentHash).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Turns a VectorSearchFilter into a Qdrant filter with the same meaning as the other stores. */
export function toQdrantFilter(filter?: VectorSearchFilter): { must: Condition[]; must_not: Condition[] } {
  const must: Condition[] = [];
  const must_not: Condition[] = [];
  const categories = filter?.category ? (Array.isArray(filter.category) ? filter.category : [filter.category]) : null;
  if (categories) must.push({ key: "metadata.category", match: { any: categories } });
  if (filter?.excludeCategory?.length) must_not.push({ key: "metadata.category", match: { any: filter.excludeCategory } });
  if (!categories && !filter?.excludeCategory?.length) must_not.push({ key: "metadata.category", match: { value: "system" } });
  const { after, before } = occurredRange(filter);
  if (after || before) {
    must.push({
      key: "occurredAtMs",
      range: { ...(after && { gte: Date.parse(after) }), ...(before && { lte: Date.parse(before) }) },
    });
  }
  for (const [key, value] of Object.entries(filter ?? {})) {
    if (RESERVED_FILTER_KEYS.has(key) || value === undefined) continue;
    must.push({ key: `metadata.${key}`, match: { value } });
  }
  return { must, must_not };
}

function filePathFor(metadata: Record<string, unknown>): string {
  const source = metadata.source as string | undefined;
  if (source) {
    return ["github", "linkedin", "strava"].includes(source.toLowerCase())
      ? `api://${source.toLowerCase()}/${metadata.type || "data"}`
      : `file://${source}`;
  }
  return (metadata.filePath as string) || (metadata.path as string) || "unknown";
}

const toDoc = (id: string | number, p: Payload, embedding?: number[]): Document => ({
  id: String(id),
  filePath: p.filePath,
  content: p.content,
  metadata: p.metadata,
  embedding,
  lastUpdatedAt: new Date(p.lastUpdatedAtMs).toISOString(),
  occurredAt: new Date(p.occurredAtMs).toISOString(),
});

export class QdrantVectorStore {
  private client: QdrantClient;
  private ready: Promise<void> | null = null;
  private dims: number | null = null;

  constructor(
    url = process.env.QDRANT_URL || "http://127.0.0.1:6333",
    private collection = process.env.QDRANT_COLLECTION || "document_chunks",
  ) {
    this.client = new QdrantClient({ url, apiKey: process.env.QDRANT_API_KEY, checkCompatibility: false });
  }

  private get logCollection() {
    return `${this.collection}_hallucinations`;
  }

  /** Creates the collections on first use; the vector size comes from the first embedding. */
  private async ensure(dims?: number): Promise<boolean> {
    const { exists } = await this.client.collectionExists(this.collection);
    if (exists) {
      if (this.dims === null) {
        const info = await this.client.getCollection(this.collection);
        const vectors = info.config.params.vectors as { size: number };
        this.dims = vectors.size;
      }
      return true;
    }
    if (!dims) return false;
    await this.client.createCollection(this.collection, { vectors: { size: dims, distance: "Cosine" } });
    // Payload indexes: Qdrant uses them to filter during the HNSW search.
    await this.client.createPayloadIndex(this.collection, { field_name: "metadata.category", field_schema: "keyword" });
    await this.client.createPayloadIndex(this.collection, { field_name: "metadata.source", field_schema: "keyword" });
    await this.client.createPayloadIndex(this.collection, { field_name: "metadata._contentHash", field_schema: "keyword" });
    await this.client.createPayloadIndex(this.collection, { field_name: "occurredAtMs", field_schema: "integer" });
    this.dims = dims;
    return true;
  }

  private async scrollAll(filter?: Record<string, unknown>, withVector = false) {
    if (!(await this.ensure())) return [];
    const out: { id: string | number; payload: Payload; vector?: number[] }[] = [];
    let offset: string | number | undefined = undefined;
    do {
      const page = await this.client.scroll(this.collection, {
        limit: 256,
        offset,
        filter,
        with_payload: true,
        with_vector: withVector,
      });
      for (const p of page.points) out.push({ id: p.id, payload: p.payload as Payload, vector: p.vector as number[] | undefined });
      offset = (page.next_page_offset as string | number | null | undefined) ?? undefined;
    } while (offset !== undefined);
    return out;
  }

  async getAllDocuments(): Promise<Document[]> {
    return (await this.scrollAll()).map((p) => toDoc(p.id, p.payload));
  }

  async deleteDocuments(ids: string[]): Promise<void> {
    if (ids.length === 0 || !(await this.ensure())) return;
    await this.client.delete(this.collection, { points: ids, wait: true });
  }

  async deleteStaleDocuments(daysStale: number): Promise<number> {
    if (!(await this.ensure())) return 0;
    const cutoff = Date.now() - daysStale * 24 * 60 * 60 * 1000;
    const filter = { must: [{ key: "lastUpdatedAtMs", range: { lt: cutoff } }] };
    const { count } = await this.client.count(this.collection, { filter, exact: true });
    if (count > 0) await this.client.delete(this.collection, { filter, wait: true });
    return count;
  }

  async addDocumentsWithEmbeddings(
    documents: { content: string; embedding: number[]; metadata: Record<string, unknown> }[],
  ): Promise<Document[]> {
    if (documents.length === 0) return [];
    await this.ensure(documents[0].embedding.length);
    const now = Date.now();
    const points = documents.map((d) => {
      if (this.dims !== null && d.embedding.length !== this.dims) {
        throw new Error(`Embedding has ${d.embedding.length} dimensions, collection expects ${this.dims}`);
      }
      const metadata = { ...d.metadata };
      const hash = (metadata._contentHash as string) || crypto.createHash("sha256").update(d.content).digest("hex");
      metadata._contentHash = hash;
      const payload: Payload = {
        content: d.content,
        filePath: filePathFor(metadata),
        metadata,
        lastUpdatedAtMs: now,
        occurredAtMs: metadata.occurredAt ? new Date(metadata.occurredAt as string).getTime() : now,
      };
      return { id: pointIdFor(hash), vector: d.embedding, payload };
    });
    await this.client.upsert(this.collection, { points, wait: true });
    return points.map((p) => toDoc(p.id, p.payload, p.vector));
  }

  async addDocumentWithEmbedding(
    content: string,
    embedding: number[],
    metadata: Record<string, unknown> = {},
  ): Promise<Document> {
    const [doc] = await this.addDocumentsWithEmbeddings([{ content, embedding, metadata }]);
    return doc;
  }

  async addDocument(content: string, metadata: Record<string, unknown> = {}): Promise<Document> {
    const embedding = await getEmbeddingProvider().embed(content);
    return this.addDocumentWithEmbedding(content, embedding, metadata);
  }

  /** Dense search only; Qdrant's sparse-vector hybrid would need a second (BM25) vector per point. */
  async search(query: string, limit = 3, filter?: VectorSearchFilter): Promise<{ doc: Document; score: number }[]> {
    if (!(await this.ensure())) return [];
    const embedding = await getEmbeddingProvider().embed(query);
    return this.searchByVector(embedding, limit, filter);
  }

  async searchByVector(embedding: number[], limit = 3, filter?: VectorSearchFilter) {
    if (!(await this.ensure())) return [];
    const { points } = await this.client.query(this.collection, {
      query: embedding,
      limit,
      filter: toQdrantFilter(filter),
      with_payload: true,
    });
    return points.map((h) => ({ doc: toDoc(h.id, h.payload as Payload), score: h.score }));
  }

  async getDocumentsByTimeRange(startDate: Date, endDate: Date, sourcePrefix?: string): Promise<Document[]> {
    const filter = { must: [{ key: "occurredAtMs", range: { gte: startDate.getTime(), lte: endDate.getTime() } }] };
    const docs = (await this.scrollAll(filter)).map((p) => toDoc(p.id, p.payload));
    return sourcePrefix ? docs.filter((d) => String(d.metadata.source ?? "").startsWith(sourcePrefix)) : docs;
  }

  // Every write already waits for Qdrant, so there is nothing to flush or load.
  async save(): Promise<void> {}
  async load(): Promise<void> {}

  async clear(): Promise<void> {
    for (const c of [this.collection, this.logCollection]) {
      const { exists } = await this.client.collectionExists(c);
      if (exists) await this.client.deleteCollection(c);
    }
    this.dims = null;
  }

  private async ensureLog() {
    const { exists } = await this.client.collectionExists(this.logCollection);
    if (!exists) await this.client.createCollection(this.logCollection, { vectors: { size: 1, distance: "Dot" } });
  }

  async logHallucination(query: string, response: string, isSafe: boolean, feedback?: string): Promise<void> {
    await this.ensureLog();
    await this.client.upsert(this.logCollection, {
      wait: true,
      points: [{
        id: crypto.randomUUID(),
        vector: [1],
        payload: { query, response, isSafe, feedback: feedback ?? null, createdAt: new Date().toISOString(), corrected: false, proposedCorrection: null },
      }],
    });
  }

  async getHallucinations(): Promise<HallucinationLog[]> {
    await this.ensureLog();
    const { points } = await this.client.scroll(this.logCollection, { limit: 1000, with_payload: true });
    return points
      .map((p) => ({ id: String(p.id), ...(p.payload as Omit<HallucinationLog, "id">) }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markHallucinationCorrected(id: string): Promise<void> {
    await this.ensureLog();
    await this.client.setPayload(this.logCollection, { points: [id], payload: { corrected: true }, wait: true });
  }

  async saveCorrectionDraft(id: string, draft: string): Promise<void> {
    await this.ensureLog();
    await this.client.setPayload(this.logCollection, { points: [id], payload: { proposedCorrection: draft }, wait: true });
  }
}
