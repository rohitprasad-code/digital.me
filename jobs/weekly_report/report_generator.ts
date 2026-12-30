import { getProfile } from "../../utils/workspace";
import fs from "fs";
import path from "path";
import { WEEKLY_REPORT_PROMPT } from "../../model/prompts/weekly_report";
import { getLLMProvider } from "../../model/providers/provider";
import { log, logger } from "../../utils/logger";
import { REPORTS_DIR } from "../../utils/paths";
import { VectorStore } from "../../memory/vector_store";
import type { Document } from "../../memory/vector_store/types";

export interface ActivityData {
  start_date?: string;
  created_at?: string;
  date?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export type ActivityFormatter = (act: ActivityData, dateFormatted: string) => string;

export const FORMATTERS: Record<string, ActivityFormatter> = {
  strava: (act, dateFormatted) => {
    const dist = act.distance ? `${(Number(act.distance) / 1000).toFixed(2)}km` : "";
    const time = act.moving_time ? `${Math.round(Number(act.moving_time) / 60)}mins` : "";
    const details = [dist, time].filter(Boolean).join(", ");
    return `- [${dateFormatted}] Strava Workout: "${act.name || act.type || "Workout"}" (${details})`;
  },
  github: (act, dateFormatted) => {
    const descStr = typeof act.description === "string" ? ` - ${act.description.substring(0, 150)}` : "";
    return `- [${dateFormatted}] GitHub Repository: "${act.name || "Repo"}"${descStr}`;
  },
  "presence-monitor": (act, dateFormatted) => {
    return `- [${dateFormatted}] System Presence: ${act.active_app || "Active"} (CPU: ${act.cpu_load_1m || "N/A"}, Memory: ${act.memory_used || "N/A"})`;
  }
};

export const defaultFormatter: ActivityFormatter = (act, dateFormatted) => {
  const title = act.title || act.name || act.type || act.text || "Log Entry";
  const desc = typeof act.text === "string" && act.text !== title 
    ? act.text 
    : (typeof act.description === "string" ? act.description : "");
  
  if (desc) {
    return `- [${dateFormatted}] ${title}: ${desc.substring(0, 200)}`;
  }

  // Fallback to serialization of interesting keys
  const keys = Object.keys(act).filter(k => !["start_date", "created_at", "date", "updated_at", "title", "name", "type", "text", "description"].includes(k));
  if (keys.length > 0) {
    const details = keys.slice(0, 3).map(k => `${k}: ${JSON.stringify(act[k])}`).join(", ");
    return `- [${dateFormatted}] ${title} (${details.substring(0, 150)})`;
  }

  return `- [${dateFormatted}] ${title}`;
};

export function registerFormatter(source: string, formatter: ActivityFormatter) {
  FORMATTERS[source] = formatter;
}


const REPORT_DAYS = 7;
/** Per source, to stay within the model's rate limits. */
const MAX_LINES = 30;

/** "(ID: 123)" tells repeats apart but means nothing to a reader. */
const ID_TAG = /\s*\(ID:\s*\d+\)/g;

const day = (date: Date) => date.toISOString().slice(0, 10);

const itemDate = (item: ActivityData) => item.start_date || item.created_at || item.date || item.updated_at;

/** One synced document as items: JSON lists are split, plain text stays one item. */
function itemsOf(doc: Document): ActivityData[] {
  const raw = (doc.metadata?.rawData as string) || doc.content;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const list = [parsed, parsed.activities, parsed.repositories].find(Array.isArray) ?? [parsed];
      return list.filter((item: unknown) => item && typeof item === "object");
    }
  } catch {
    // Not JSON: a line of text from the tool.
  }
  return [{ text: raw.trim() }];
}

/** The activities since a date as text, one line each and oldest first; "" when there are none. */
export function summarizeActivities(docs: Document[], since: Date): string {
  const sources = new Map<string, { date: Date; line: string }[]>();
  const seen = new Set<string>();

  for (const doc of docs) {
    const source = String(doc.metadata.source).split(":")[1];
    for (const item of itemsOf(doc)) {
      const id = `${source}:${item.id || item.name || item.text || JSON.stringify(item)}`;
      const date = new Date(itemDate(item) ?? doc.occurredAt ?? NaN);
      // Without a date there is no telling that it happened this week.
      if (seen.has(id) || isNaN(date.getTime()) || date < since) continue;
      seen.add(id);
      // The source formatters read JSON fields; a text line already says it all.
      const keys = Object.keys(item);
      const line =
        keys.length === 1 && keys[0] === "text"
          ? `- [${day(date)}] ${String(item.text).replace(ID_TAG, "").slice(0, 300)}`
          : (FORMATTERS[source] ?? defaultFormatter)(item, day(date));
      sources.set(source, [...(sources.get(source) ?? []), { date, line }]);
    }
  }

  return [...sources]
    .map(([source, items]) => {
      items.sort((a, b) => a.date.getTime() - b.date.getTime());
      const lines = items.slice(0, MAX_LINES).map((item) => item.line);
      if (items.length > MAX_LINES) lines.push(`- ... and ${items.length - MAX_LINES} more entries.`);
      return `### Source: ${source.toUpperCase()} (${items.length} in total)\n${lines.join("\n")}\n`;
    })
    .join("\n");
}

/** Written without the model, which would fill an empty week with made-up achievements. */
export const emptyReport = (from: Date, to: Date) => `# Weekly report

No activity was synced from your connected apps between ${day(from)} and ${day(to)}, so there is nothing to sum up.

If you were active, check that the apps are online on the Tools page, then write the report again.
`;

export async function generateWeeklyReport(): Promise<string> {
  logger.log("Report /generate");

  const now = new Date();
  const since = new Date(now.getTime() - REPORT_DAYS * 24 * 60 * 60 * 1000);

  // An unreadable store throws: that is not the same as a week without activity.
  const vectorStore = new VectorStore();
  await vectorStore.load();
  const activities = summarizeActivities(await vectorStore.getDocumentsByTimeRange(since, now, "mcp:"), since);

  const reportMarkdown = activities ? await writeReport(activities) : emptyReport(since, now);

  const today = new Date().toISOString().split("T")[0]; // YYYY-MM-DD
  const reportsDir = REPORTS_DIR;

  fs.mkdirSync(reportsDir, { recursive: true });

  const reportPath = path.join(reportsDir, `${today}.md`);
  fs.writeFileSync(reportPath, reportMarkdown, "utf-8");

  logger.log("Report /output");

  return reportMarkdown;
}

async function writeReport(activities: string): Promise<string> {
  const name = String(getProfile().profile?.name ?? "").trim().split(/\s+/)[0] || "the owner";
  // Functions, so a "$" in the data isn't read as a replacement pattern.
  const prompt = WEEKLY_REPORT_PROMPT.replaceAll("{{name}}", () => name).replace("{{data}}", () => activities);
  log.info("Calling LLM to synthesize report...");
  const response = await getLLMProvider().chat([{ role: "user", content: prompt }], { temperature: 0.2 });
  return response.content;
}
