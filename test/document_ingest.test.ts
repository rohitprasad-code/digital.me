import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../model/providers/embeddings", () => ({
  embeddingModelId: () => "test:embed",
  getEmbeddingProvider: () => ({ embed: async () => [0.1, 0.2, 0.3] }),
}));

import { EmbeddingPipeline } from "../jobs/embedding_pipeline";
import type { Document, VectorStore } from "../memory/vector_store";
import type { ChatMessage, LLMProvider } from "../model/providers/provider";
import { DocumentSchema, ingestDocument, toChunks } from "../memory/data_processing/document_ingest";

/** In-memory stand-in for the Postgres store. */
class MemoryStore {
  docs: Document[] = [];
  private next = 1;
  async getAllDocuments() {
    return [...this.docs];
  }
  async addDocumentWithEmbedding(content: string, embedding: number[], metadata: Record<string, unknown>) {
    const doc = { id: String(this.next++), content, embedding, metadata } as Document;
    this.docs.push(doc);
    return doc;
  }
  async addDocumentsWithEmbeddings(rows: { content: string; embedding: number[]; metadata: Record<string, unknown> }[]) {
    const out: Document[] = [];
    for (const r of rows) out.push(await this.addDocumentWithEmbedding(r.content, r.embedding, r.metadata));
    return out;
  }
  async deleteDocuments(ids: string[]) {
    this.docs = this.docs.filter((d) => !ids.includes(d.id));
  }
}

/** LLM that answers classify/extract prompts from a script and counts calls. */
class ScriptedLLM {
  calls: string[] = [];
  constructor(private reply: (prompt: string) => string) {}
  async chat(messages: ChatMessage[]) {
    const prompt = messages[messages.length - 1].content;
    this.calls.push(prompt);
    return { content: this.reply(prompt) };
  }
}

const RESUME = JSON.stringify({
  title: "Resume of Rohit Prasad",
  summary: "Software engineer.",
  items: [
    { kind: "education", name: "B.Tech CSE, KIIT", date: 2024, details: [] },
    { kind: "Experience", name: "SDE at Acme", date: "2024 - Present", details: ["Built X"] },
    { kind: "skill", name: "Languages", details: ["TypeScript", "Python"] },
    { kind: "skill", name: "Tools", details: ["Docker"] },
    { kind: "skill", name: "Cloud", details: ["AWS"] },
  ],
});
const RESUME_TEXT = "Rohit Prasad\nEXPERIENCE\nAcme SDE 2024 - Present\nSKILLS\nTypeScript";

function setup(reply: (p: string) => string) {
  const store = new MemoryStore();
  const llm = new ScriptedLLM(reply);
  const pipeline = () => new EmbeddingPipeline(store as unknown as VectorStore);
  const run = (text: string, name = "resume.pdf") =>
    ingestDocument(text, name, pipeline(), llm as unknown as LLMProvider);
  return { store, llm, run };
}

describe("generic chunks", () => {
  it("one chunk per item, kind normalised, plus an overview", () => {
    const chunks = toChunks(DocumentSchema.parse(JSON.parse(RESUME)));
    expect(chunks.map((c) => c.meta.type)).toEqual([
      "overview", "education", "experience", "skill", "skill", "skill",
    ]);
    expect(chunks[2].text).toBe("Experience: SDE at Acme (2024 - Present) [from Resume of Rohit Prasad]\n- Built X");
    expect(chunks[1].text).toContain("(2024)"); // number date accepted
  });

  it("works for a non-resume document with the same code", () => {
    const data = DocumentSchema.parse({
      title: "AWS certificate",
      items: [{ kind: "certificate", name: "AWS Cloud Practitioner", date: "2025-03" }],
    });
    expect(toChunks(data)[1].text).toBe("Certificate: AWS Cloud Practitioner (2025-03) [from AWS certificate]");
  });
});

describe("ingestDocument versioning", () => {
  let env: ReturnType<typeof setup>;
  beforeEach(() => {
    env = setup(() => RESUME);
  });

  it("stores every structured chunk plus raw chunks, all tagged with the file version", async () => {
    expect(await env.run(RESUME_TEXT)).toBe("stored");
    const skills = env.store.docs.filter((d) => d.metadata?.type === "skill");
    expect(skills).toHaveLength(3);
    const hashes = new Set(env.store.docs.map((d) => d.metadata?.fileHash));
    expect(hashes.size).toBe(1);
    expect(env.store.docs.every((d) => d.metadata?.fileChunks === env.store.docs.length)).toBe(true);
    expect(env.store.docs.some((d) => d.metadata?.type === "document")).toBe(true);
  });

  it("re-ingesting the same file skips the LLM and stores nothing new", async () => {
    await env.run(RESUME_TEXT);
    const rows = env.store.docs.length;
    const calls = env.llm.calls.length;
    expect(await env.run(RESUME_TEXT)).toBe("unchanged");
    expect(env.llm.calls.length).toBe(calls);
    expect(env.store.docs.length).toBe(rows);
  });

  it("a changed file replaces the old version, even if the LLM output differs", async () => {
    await env.run(RESUME_TEXT);
    const oldHash = env.store.docs[0].metadata?.fileHash;
    // Same person, the model now spells things differently.
    const store = env.store;
    const llm2 = new ScriptedLLM(() => RESUME.replace("SDE at Acme", "SDE at ACME Inc."));
    await ingestDocument(RESUME_TEXT + "\nAWS certified", "resume.pdf", new EmbeddingPipeline(store as unknown as VectorStore), llm2 as unknown as LLMProvider);
    expect(store.docs.some((d) => d.metadata?.fileHash === oldHash)).toBe(false);
    expect(store.docs.some((d) => d.content.includes("SDE at Acme "))).toBe(false);
    expect(store.docs.filter((d) => d.metadata?.type === "experience")).toHaveLength(1);
  });

  it("keeps other files and pre-versioning rows of other sources alone", async () => {
    env.store.docs.push({ id: "x1", content: "me", metadata: { source: "me.json" } } as Document);
    env.store.docs.push({ id: "x2", content: "old", metadata: { source: "resume.pdf", type: "skill" } } as Document);
    await env.run(RESUME_TEXT);
    expect(env.store.docs.find((d) => d.id === "x1")).toBeDefined();
    // The legacy resume row (no fileHash) is replaced.
    expect(env.store.docs.find((d) => d.id === "x2")).toBeUndefined();
  });

  it("failed extraction stores raw chunks and retries on the next sync", async () => {
    const failing = setup(() => "not json");
    expect(await failing.run(RESUME_TEXT, "notes.md")).toBe("partial");
    expect(failing.store.docs.length).toBeGreaterThan(0);
    expect(failing.store.docs.every((d) => d.metadata?.type === "document")).toBe(true);
    const calls = failing.llm.calls.length;
    await failing.run(RESUME_TEXT, "notes.md");
    expect(failing.llm.calls.length).toBeGreaterThan(calls); // not "unchanged"
  });

  it("if embedding fails, the previous version is kept", async () => {
    await env.run(RESUME_TEXT);
    const before = env.store.docs.map((d) => d.id);
    const store = env.store;
    const pipeline = new EmbeddingPipeline(store as unknown as VectorStore);
    vi.spyOn(pipeline, "syncDocuments").mockImplementation(async (batch) => batch.map(() => null));
    const out = await ingestDocument(RESUME_TEXT + " v2", "resume.pdf", pipeline, env.llm as unknown as LLMProvider);
    expect(out).toBe("partial");
    expect(store.docs.map((d) => d.id)).toEqual(before);
  });
});
