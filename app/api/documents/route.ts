import { NextRequest, NextResponse } from "next/server";
import { VectorStore } from "@/memory/vector_store";
import { canSee, visibilityOf } from "@/memory/visibility";
import { viewerOf } from "@/utils/viewer";

const vectorStore = new VectorStore();

export async function GET(req: NextRequest) {
  try {
    await vectorStore.load();
    // Same rule as chat retrieval: a visitor only lists what they could be answered from.
    const viewer = viewerOf(req);
    const documents = (await vectorStore.getAllDocuments()).filter((d) => canSee(viewer, visibilityOf(d.metadata ?? {})));
    // Return document chunks, stripping embeddings to save size/bandwidth
    const docsWithoutEmbeddings = documents.map(({ id, filePath, content, metadata, lastUpdatedAt, occurredAt }) => ({
      id,
      filePath,
      content,
      metadata: { ...metadata, visibility: visibilityOf(metadata ?? {}) },
      lastUpdatedAt,
      occurredAt,
    }));
    return NextResponse.json({ documents: docsWithoutEmbeddings });
  } catch (error) {
    console.error("Failed to fetch documents:", error);
    return NextResponse.json(
      { error: "Failed to fetch documents" },
      { status: 500 }
    );
  }
}
