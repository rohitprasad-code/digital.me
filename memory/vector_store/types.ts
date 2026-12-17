export type MemoryCategory = "static" | "dynamic" | "conversational" | "system";

export interface VectorSearchFilter {
  category?: MemoryCategory | MemoryCategory[];
  excludeCategory?: MemoryCategory[];
  source?: string;
  /** Only documents whose occurredAt is on or after this time. */
  occurredAfter?: Date | string;
  /** Only documents whose occurredAt is on or before this time. */
  occurredBefore?: Date | string;
  /**
   * Who is asking; only chunks they may see are returned (see memory/visibility).
   * Left out means "public": a caller that forgets gets the least, not the most.
   */
  viewer?: "public" | "recruiter" | "owner";
  [key: string]: unknown;
}

/** Filter keys with their own meaning; every other key is a metadata equality match. */
export const RESERVED_FILTER_KEYS = new Set(["category", "excludeCategory", "occurredAfter", "occurredBefore", "viewer"]);

/** The filter's time range as ISO strings (null = open end). Throws on an invalid date. */
export function occurredRange(filter?: VectorSearchFilter): { after: string | null; before: string | null } {
  const iso = (v: Date | string | undefined, name: string) => {
    if (v === undefined || v === null || v === "") return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid ${name}: ${String(v)}`);
    return d.toISOString();
  };
  return { after: iso(filter?.occurredAfter, "occurredAfter"), before: iso(filter?.occurredBefore, "occurredBefore") };
}

export interface Document {
  id: string;
  filePath?: string;
  content: string;
  metadata: Record<string, unknown>;
  embedding?: number[];
  lastUpdatedAt?: string | Date;
  occurredAt?: string | Date;
}

export interface HallucinationLog {
  id: string;
  query: string;
  response: string;
  isSafe: boolean;
  feedback: string | null;
  createdAt: string;
  corrected?: boolean;
  proposedCorrection?: string | null;
}

export interface IVectorStore {
  getAllDocuments(): Promise<Document[]> | Document[];
  deleteDocuments(ids: string[]): Promise<void>;
  deleteStaleDocuments(daysStale: number): Promise<number>;
  setDocuments?(docs: Document[]): void;
  addDocumentsWithEmbeddings?(
    documents: { content: string; embedding: number[]; metadata: Record<string, unknown> }[]
  ): Promise<Document[]>;
  addDocumentWithEmbedding(
    content: string,
    embedding: number[],
    metadata?: Record<string, unknown>,
    autoSave?: boolean,
  ): Promise<Document>;
  addDocument(
    content: string,
    metadata?: Record<string, unknown>,
    autoSave?: boolean,
  ): Promise<Document>;
  search(
    query: string,
    limit?: number,
    filter?: VectorSearchFilter,
  ): Promise<{ doc: Document; score: number }[]>;
  save(): Promise<void>;
  load(): Promise<void>;
  clear(): Promise<void>;
  logHallucination(
    query: string,
    response: string,
    isSafe: boolean,
    feedback?: string,
  ): Promise<void>;
  getHallucinations(): Promise<HallucinationLog[]>;
  markHallucinationCorrected(id: string): Promise<void>;
  saveCorrectionDraft(id: string, draft: string): Promise<void>;
  getDocumentsByTimeRange(
    startDate: Date,
    endDate: Date,
    sourcePrefix?: string,
  ): Promise<Document[]>;
  close?(): Promise<void>;
}

