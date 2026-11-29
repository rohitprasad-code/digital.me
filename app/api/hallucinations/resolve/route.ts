import { NextRequest, NextResponse } from "next/server";
import { resolveCorrection } from "@/jobs/correction_worker";
import { isAdminRequest } from "@/utils/admin_auth";

export async function POST(req: NextRequest) {
  // Approving writes into the twin's permanent memory.
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }
  try {
    const { id, action, text } = await req.json();
    if (typeof id !== "string" || (action !== "approve" && action !== "dismiss")) {
      return NextResponse.json({ error: 'Expected { id, action: "approve" | "dismiss", text? }' }, { status: 400 });
    }
    const result = await resolveCorrection(id, action, typeof text === "string" ? text : undefined);
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    console.error("Failed to resolve correction:", error);
    return NextResponse.json({ error: "Failed to resolve correction" }, { status: 500 });
  }
}
