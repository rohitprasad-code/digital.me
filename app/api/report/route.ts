import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { generateWeeklyReport } from "../../../jobs/weekly_report";
import { ingest } from "../../../memory/ingest";
import { isAdminRequest } from "@/utils/admin_auth";

// Reports summarise private activity (Strava, commits): owner only.
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Owner only" }, { status: 403 });
  }
  const searchParams = req.nextUrl.searchParams;
  const dateStr = searchParams.get("date"); // YYYY-MM-DD

  const reportsDir = path.join(process.cwd(), "data", "reports");

  if (!fs.existsSync(reportsDir)) {
    return NextResponse.json({ error: "No reports found." }, { status: 404 });
  }

  if (dateStr) {
    // Strict YYYY-MM-DD: anything else (e.g. "../../x") could escape reportsDir.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return NextResponse.json(
        { error: "Invalid date. Use YYYY-MM-DD." },
        { status: 400 },
      );
    }
    // Read only a file that is actually listed in reportsDir, never a path
    // built from the request.
    const fileName = fs
      .readdirSync(reportsDir)
      .find((f) => f === `${dateStr}.md`);
    if (!fileName) {
      return NextResponse.json(
        { error: "Report not found for given date." },
        { status: 404 },
      );
    }
    const content = fs.readFileSync(path.join(reportsDir, fileName), "utf-8");
    return NextResponse.json({ content });
  }

  // Find latest
  const files = fs
    .readdirSync(reportsDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .reverse();

  if (files.length === 0) {
    return NextResponse.json({ error: "No reports found." }, { status: 404 });
  }

  const latestFile = path.join(reportsDir, files[0]);
  const content = fs.readFileSync(latestFile, "utf-8");

  return NextResponse.json({ content });
}

export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Owner only" }, { status: 403 });
  }
  try {
    // 1. Force sync latest MCP data into Vector Database
    await ingest();
    // 2. Generate the report based on fresh data
    const reportMarkdown = await generateWeeklyReport();
    return NextResponse.json({ content: reportMarkdown });
  } catch (error) {
    console.error("Failed to generate report:", error);
    return NextResponse.json(
      { error: "Failed to generate report." },
      { status: 500 },
    );
  }
}
