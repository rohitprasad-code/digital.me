import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getMcpFile, saveMcpFile } from "@/utils/workspace";
import { maskServers, unmaskServers } from "@/utils/mcp_secrets";
import { reloadMcpTools } from "@/model/registry/tools";
import { isAdminRequest } from "@/utils/admin_auth";

const forbidden = () => NextResponse.json({ error: "Not authorized" }, { status: 403 });

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  const file = getMcpFile();
  return NextResponse.json({ ...file, mcpServers: maskServers(file.mcpServers ?? {}) });
}

/** Saves the servers, keeping masked secrets as they were, then reconnects on the next request. */
export async function PUT(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  try {
    const body = await req.json();
    const stored = getMcpFile();
    const servers = unmaskServers(body?.mcpServers ?? {}, stored.mcpServers ?? {});
    const saved = saveMcpFile({ ...stored, ...body, mcpServers: servers });
    await reloadMcpTools();
    return NextResponse.json({ ...saved, mcpServers: maskServers(saved.mcpServers ?? {}) });
  } catch (e) {
    const error = e instanceof ZodError ? e.issues.map((i) => `${i.path.join(".") || "mcp"}: ${i.message}`).join("; ") : String(e);
    return NextResponse.json({ error }, { status: 400 });
  }
}
