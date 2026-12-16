import { NextRequest, NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import { knowledgeDir, safeKnowledgePath } from "@/utils/workspace";
import { ingestNow, forgetFile, SUPPORTED_EXTENSIONS } from "@/memory/knowledge";
import { isAdminRequest } from "@/utils/admin_auth";

export const runtime = "nodejs";
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const forbidden = () => NextResponse.json({ error: "Not authorized" }, { status: 403 });

async function listFiles() {
  const dir = knowledgeDir();
  await fs.mkdir(dir, { recursive: true });
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((e) => e.isFile() && !e.name.startsWith("."))
      .map(async (e) => {
        const stat = await fs.stat(path.join(dir, e.name));
        return { name: e.name, bytes: stat.size, updatedAt: stat.mtime.toISOString() };
      }),
  );
  return files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  return NextResponse.json({ files: await listFiles(), supported: SUPPORTED_EXTENSIONS });
}

/** Saves dropped files into the knowledge folder and embeds each one. */
export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  const form = await req.formData();
  const results: { name: string; ok: boolean; error?: string }[] = [];
  for (const item of form.getAll("files")) {
    if (typeof item === "string") continue;
    const name = path.basename(item.name).replace(/[^\w.\- ]+/g, "_");
    const ext = path.extname(name).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      results.push({ name, ok: false, error: `Unsupported type ${ext || "(none)"}` });
      continue;
    }
    if (item.size > MAX_FILE_BYTES) {
      results.push({ name, ok: false, error: "Larger than 20 MB" });
      continue;
    }
    try {
      const target = safeKnowledgePath(name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, Buffer.from(await item.arrayBuffer()));
      await forgetFile(name);
      const ok = await ingestNow(target);
      results.push({ name, ok, error: ok ? undefined : "Saved, but no parser handles this type" });
    } catch (e) {
      results.push({ name, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return NextResponse.json({ results, files: await listFiles() });
}

/** Removes a file and every chunk it produced. */
export async function DELETE(req: NextRequest) {
  if (!isAdminRequest(req)) return forbidden();
  const name = req.nextUrl.searchParams.get("name") || "";
  try {
    const target = safeKnowledgePath(path.basename(name));
    await fs.rm(target, { force: true });
    const removed = await forgetFile(path.basename(name));
    return NextResponse.json({ ok: true, removedChunks: removed, files: await listFiles() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
