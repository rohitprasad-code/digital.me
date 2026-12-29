import { NextResponse } from "next/server";
import { health } from "@/utils/health";

export const dynamic = "force-dynamic";

// For the container's health check and uptime monitors. Says which part is
// down, never why: error text can hold hostnames and account ids.
export async function GET() {
  const report = await health();
  return NextResponse.json(report, {
    status: report.status === "down" ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
