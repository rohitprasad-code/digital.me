import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getProfile, saveProfile } from "@/utils/workspace";
import { isAdminRequest } from "@/utils/admin_auth";

const forbidden = () => NextResponse.json({ error: "Not authorized" }, { status: 403 });
const invalid = (e: unknown) =>
  NextResponse.json({ error: e instanceof ZodError ? e.issues.map((i) => `${i.path.join(".") || "profile"}: ${i.message}`).join("; ") : String(e) }, { status: 400 });

// The full profile includes contact details, so even reading it needs the admin token.
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  return NextResponse.json({ profile: getProfile() });
}

export async function PUT(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  try {
    const { profile } = await req.json();
    return NextResponse.json({ profile: saveProfile(profile) });
  } catch (e) {
    return invalid(e);
  }
}
