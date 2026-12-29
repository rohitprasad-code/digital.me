/**
 * Reads PDF pages as pictures, for the two cases where the text layer isn't
 * enough: tables (the text layer has no rows or columns) and scans (no text at
 * all). Every other page stays with the text layer, which is free and exact.
 *
 *   VISION=tables  pages with a table (needs GEMINI_API_KEY)
 *   VISION=all     scans too. A scan has no text layer to find the owner's
 *                  phone or email in, so the page is sent as it is.
 *   unset          off
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { PDFParse } from "pdf-parse";
import { contactEntries, stripEntries } from "../../model/middleware/output_filter";
import { readPageImage } from "../../model/providers/gemini/vision";
import { log } from "../../utils/logger";

export type VisionMode = "off" | "tables" | "all";

export function visionMode(env: Record<string, string | undefined> = process.env): VisionMode {
  const v = (env.VISION ?? "").toLowerCase();
  return (v === "tables" || v === "all") && env.GEMINI_API_KEY ? v : "off";
}

const SCAN_MAX_CHARS = 40;

export function reasonForVision(textLength: number, table: boolean, mode: VisionMode): "table" | "scan" | null {
  if (mode === "off") return null;
  if (textLength < SCAN_MAX_CHARS) return mode === "all" ? "scan" : null;
  return table ? "table" : null;
}

const numbersIn = (s: string) => new Set((s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, "")));

/** Numbers the model wrote that aren't on the page. Any at all means it misread or made something up. */
export function inventedNumbers(markdown: string, pageText: string): string[] {
  const real = numbersIn(pageText);
  return [...numbersIn(markdown)].filter((n) => !real.has(n));
}

export interface TextItem { str: string; x: number; y: number; w: number; h: number }
export interface Box { x: number; y: number; w: number; h: number }

function linesOf(items: TextItem[]): TextItem[][] {
  const lines: TextItem[][] = [];
  for (const it of items.filter((i) => i.str.trim())) {
    const line = lines.find((l) => Math.abs(l[0].y - it.y) < Math.max(l[0].h, it.h) / 2);
    if (line) line.push(it);
    else lines.push([it]);
  }
  return lines.map((l) => [...l].sort((a, b) => a.x - b.x));
}

/**
 * True when three or more lines in a row have three or more cells starting at
 * the same places. (pdf-parse's getTable misses tables drawn by browsers.)
 */
export function hasTable(items: TextItem[]): boolean {
  const rows = linesOf(items)
    .sort((a, b) => a[0].y - b[0].y)
    .map((line) => {
      const starts = [line[0].x];
      for (let i = 1; i < line.length; i++) {
        const prev = line[i - 1];
        if (line[i].x - (prev.x + prev.w) > prev.h * 0.6) starts.push(line[i].x);
      }
      return { starts, h: line[0].h };
    });
  let run = 1;
  for (let i = 1; i < rows.length; i++) {
    const shared = rows[i].starts.filter((x) => rows[i - 1].starts.some((y) => Math.abs(x - y) < rows[i].h * 0.8)).length;
    run = shared >= 3 ? run + 1 : 1;
    if (run >= 3) return true;
  }
  return false;
}

/** One box per printed line that contains any of `entries`; the whole line goes, since an entry can span several pieces of text. */
export function linesToMask(items: TextItem[], entries: string[]): Box[] {
  return linesOf(items)
    .filter((l) => {
      const parts = l.map((i) => i.str);
      return stripEntries(parts.join(" "), entries).removed + stripEntries(parts.join(""), entries).removed > 0;
    })
    .map((l) => {
      const x = Math.min(...l.map((i) => i.x)) - 4;
      const y = Math.min(...l.map((i) => i.y - i.h)) - 4;
      return { x, y, w: Math.max(...l.map((i) => i.x + i.w)) + 4 - x, h: Math.max(...l.map((i) => i.y + i.h * 0.4)) + 4 - y };
    });
}

const SCALE = 2;

type PdfDoc = {
  getPage(n: number): Promise<{
    getViewport(o: { scale: number }): { transform: number[] };
    getTextContent(): Promise<{ items: { str?: string; transform?: number[]; width?: number }[] }>;
  }>;
};

/** Where each piece of text sits on the page, in pixels of the rendered image. */
export async function pageItems(parser: PDFParse, page: number): Promise<TextItem[]> {
  // getInfo opens the document if nothing has yet.
  await parser.getInfo();
  const doc = (parser as unknown as { doc?: PdfDoc }).doc;
  if (!doc) throw new Error("no page access, so contact details can't be masked");
  const p = await doc.getPage(page);
  const [a, , , d, e, f] = p.getViewport({ scale: SCALE }).transform;
  return (await p.getTextContent()).items.flatMap((it) =>
    it.str && it.transform
      ? [{ str: it.str, x: a * it.transform[4] + e, y: d * it.transform[5] + f, w: (it.width ?? 0) * SCALE, h: Math.abs(it.transform[3]) * SCALE }]
      : [],
  );
}

/** The page as a PNG, with lines holding the owner's contact details painted over. */
export async function pageImage(parser: PDFParse, page: number, entries = contactEntries()): Promise<{ png: Buffer; masked: number }> {
  const items = await pageItems(parser, page);
  const shot = await parser.getScreenshot({ scale: SCALE, partial: [page] });
  const png = Buffer.from(shot.pages[0].data);
  const boxes = linesToMask(items, entries);
  if (!boxes.length) return { png, masked: 0 };
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = "black";
  for (const b of boxes) ctx.fillRect(b.x, b.y, b.w, b.h);
  return { png: canvas.toBuffer("image/png"), masked: boxes.length };
}

const cacheDir = () => path.join(process.cwd(), "data", "processed", "vision");

/**
 * The page as Markdown, or null to keep the text layer. Results are cached by
 * image, so the same file gives the same text (and hash) on every sync.
 */
export async function readPage(parser: PDFParse, page: number, pageText: string, reason: "table" | "scan"): Promise<string | null> {
  try {
    const { png } = await pageImage(parser, page);
    const file = path.join(cacheDir(), `${crypto.createHash("sha256").update(png).digest("hex").slice(0, 24)}.md`);
    let markdown = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (!markdown) {
      const res = await readPageImage(png);
      markdown = stripEntries(res.markdown, contactEntries()).text;
      fs.mkdirSync(cacheDir(), { recursive: true });
      fs.writeFileSync(file, markdown);
      log.info(`Vision /page ${page} (${reason}): ${res.inputTokens} in, ${res.outputTokens} out, ${res.ms}ms`);
    }
    if (reason === "table") {
      const invented = inventedNumbers(markdown, pageText);
      if (invented.length) {
        log.warn(`Vision /page ${page}: rejected, ${invented.length} number(s) aren't on the page`);
        return null;
      }
    }
    return markdown;
  } catch (e) {
    log.warn(`Vision /page ${page} failed, keeping the text layer: ${String(e).slice(0, 160)}`);
    return null;
  }
}
