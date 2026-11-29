import { NextRequest, NextResponse } from "next/server";
import { runCorrectionLoop } from "@/jobs/correction_worker";
import { isAdminRequest } from "@/utils/admin_auth";

export async function POST(req: NextRequest) {
  // Drafting corrections spends LLM calls; only the owner may trigger it.
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }
  try {
    const result = await runCorrectionLoop();
    return NextResponse.json({ success: true, count: result.count });
  } catch (error) {
    console.error("Failed to run self-correction loop:", error);
    return NextResponse.json(
      { error: "Failed to run self-correction loop" },
      { status: 500 }
    );
  }
}
