import { NextRequest, NextResponse } from "next/server";
import { getLinks } from "@/utils/workspace";
import { addOrRefreshLink, removeLink } from "@/memory/links";
import { isAdminRequest } from "@/utils/admin_auth";

export const runtime = "nodejs";
const forbidden = () => NextResponse.json({ error: "Not authorized" }, { status: 403 });

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  return NextResponse.json({ links: getLinks().reverse() });
}

/** Adds a link, or re-fetches it when it is already in the list. */
export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  const { url } = await req.json().catch(() => ({}));
  if (typeof url !== "string" || !url.trim()) return NextResponse.json({ error: "Expected { url }" }, { status: 400 });
  const link = await addOrRefreshLink(url);
  return NextResponse.json({ link, links: getLinks().reverse() }, { status: link.status === "ok" ? 200 : 422 });
}

export async function DELETE(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  const ok = await removeLink(req.nextUrl.searchParams.get("id") || "");
  return NextResponse.json({ ok, links: getLinks().reverse() }, { status: ok ? 200 : 404 });
}
