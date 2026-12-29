import { NextRequest } from "next/server";
import { isAdminRequest } from "@/utils/admin_auth";
import { compareArms, readEvents, summarize } from "@/memory/quality";

export const dynamic = "force-dynamic";

/** GET ?days=14 → per-day quality metrics, newest first, plus totals. Admin only. */
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return new Response(JSON.stringify({ error: "Admin token required" }), { status: 403, headers: { "Content-Type": "application/json" } });
  }
  const days = Math.min(90, Math.max(1, Number(req.nextUrl.searchParams.get("days")) || 14));
  const events = readEvents(Date.now() - days * 86_400_000);
  return Response.json({ ...summarize(events), prompts: compareArms(events) });
}
