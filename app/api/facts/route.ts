import { NextRequest, NextResponse } from "next/server";
import { FactStore, type FactStatus } from "@/memory/facts/fact_store";
import { resolveFact } from "@/jobs/fact_review";
import { isAdminRequest } from "@/utils/admin_auth";

const STATUSES: FactStatus[] = ["pending", "approved", "rejected"];

// Proposed facts quote people's chats: owner only.
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return NextResponse.json({ error: "Owner only" }, { status: 403 });
  const status = req.nextUrl.searchParams.get("status") as FactStatus | null;
  const facts = await new FactStore().list(status && STATUSES.includes(status) ? status : undefined);
  return NextResponse.json({ facts: facts.reverse() });
}

export async function POST(req: NextRequest) {
  // Approving writes into the twin's permanent memory.
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }
  try {
    const { id, action, text } = await req.json();
    if (typeof id !== "string" || (action !== "approve" && action !== "reject")) {
      return NextResponse.json({ error: 'Expected { id, action: "approve" | "reject", text? }' }, { status: 400 });
    }
    const result = await resolveFact(id, action, typeof text === "string" ? text : undefined);
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    console.error("Failed to resolve fact:", error);
    return NextResponse.json({ error: "Failed to resolve fact" }, { status: 500 });
  }
}
