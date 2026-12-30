import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/utils/admin_auth";
import { VectorStore } from "@/memory/vector_store";
import { needsReview } from "@/utils/review";

const vectorStore = new VectorStore();

// Logged questions and answers include visitors' messages: owner only.
// ?status=open leaves out answers that passed and ones already dealt with.
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Owner only" }, { status: 403 });
  }
  try {
    await vectorStore.load();
    const logs = await vectorStore.getHallucinations();
    const open = req.nextUrl.searchParams.get("status") === "open";
    return NextResponse.json({ logs: open ? logs.filter(needsReview) : logs });
  } catch (error) {
    console.error("Failed to fetch hallucination logs:", error);
    return NextResponse.json(
      { error: "Failed to fetch logs" },
      { status: 500 }
    );
  }
}
