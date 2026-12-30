import { NextRequest, NextResponse } from "next/server";
import { viewerOf } from "@/utils/viewer";

export const dynamic = "force-dynamic";

/** Who the server takes this visitor for, so the page only offers what they can use. */
export async function GET(req: NextRequest) {
  return NextResponse.json(
    { viewer: viewerOf(req), ownerLogin: Boolean(process.env.ADMIN_TOKEN) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
