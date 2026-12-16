import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getModesFile, saveModesFile, getProfile } from "@/utils/workspace";
import { listModes, getSystemPrompt } from "@/model/prompts/core";
import { isAdminRequest } from "@/utils/admin_auth";

// Visitors need the mode list for the selector; the full prompts are admin-only.
export async function GET(req: NextRequest) {
  const preview = req.nextUrl.searchParams.get("preview");
  if (preview) {
    if (!isAdminRequest(req)) return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    return NextResponse.json({ prompt: getSystemPrompt(preview) });
  }
  if (req.nextUrl.searchParams.get("full") === "1") {
    if (!isAdminRequest(req)) return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    return NextResponse.json(getModesFile());
  }
  return NextResponse.json({ modes: listModes(), owner: String(getProfile().profile?.name ?? "") });
}

export async function PUT(req: NextRequest) {
  if (!isAdminRequest(req)) return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  try {
    return NextResponse.json(saveModesFile(await req.json()));
  } catch (e) {
    const error = e instanceof ZodError ? e.issues.map((i) => `${i.path.join(".") || "modes"}: ${i.message}`).join("; ") : String(e);
    return NextResponse.json({ error }, { status: 400 });
  }
}
