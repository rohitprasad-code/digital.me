/**
 * Text layer against vision, page by page: which words and numbers survive,
 * how long it takes and what it costs. Contact lines are painted over first.
 *   npx tsx -r dotenv/config eval/vision_pages.ts <file.pdf> [more.pdf] dotenv_config_path=.env.local
 * For a scan, pass --truth <file.pdf>: the same page with a text layer.
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { PDFParse } from "pdf-parse";
import { cleanPdfText } from "../memory/data_processing/parsers/pdf_parser";
import { hasTable, inventedNumbers, pageImage, pageItems } from "../memory/data_processing/vision";
import { contactEntries, stripEntries } from "../model/middleware/output_filter";
import { readPageImage } from "../model/providers/gemini/vision";

// USD per million tokens, Gemini 3.5 Flash-Lite list price. Check before relying on it.
const PRICE = { input: 0.3, output: 2.5 };

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.%+-]*/gu)?.map((w) => w.replace(/[.\-]+$/, "")) ?? []);
const share = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length / Math.max(1, a.size);

async function main() {
  const args = process.argv.slice(2);
  const truthFile = args.includes("--truth") ? args[args.indexOf("--truth") + 1] : undefined;
  const files = args.filter((a) => a.endsWith(".pdf") && a !== truthFile);
  const textOf = async (file: string) => cleanPdfText((await new PDFParse({ data: readFileSync(file) }).getText()).text);
  mkdirSync("eval/results/vision", { recursive: true });
  for (const file of files) {
    const started = Date.now();
    const text = await textOf(file);
    const textMs = Date.now() - started;
    const truth = stripEntries(truthFile ? await textOf(truthFile) : text, contactEntries()).text;
    const parser = new PDFParse({ data: readFileSync(file) });
    const table = hasTable(await pageItems(parser, 1));
    const { png, masked } = await pageImage(parser, 1);
    const r = await readPageImage(png);
    const cost = (r.inputTokens * PRICE.input + r.outputTokens * PRICE.output) / 1e6;
    writeFileSync(path.join("eval/results/vision", `${path.basename(file, ".pdf")}.md`), r.markdown);
    const missing = [...words(truth)].filter((w) => !words(r.markdown).has(w));
    console.log(`\n${path.basename(file)} (first page, table: ${table}, ${masked} line(s) masked)`);
    console.log(`  text layer  ${text.length} chars, ${textMs} ms, free`);
    console.log(`  vision      ${r.markdown.length} chars, ${r.ms} ms, ${r.inputTokens}+${r.outputTokens} tokens, $${cost.toFixed(5)}`);
    console.log(`  words kept ${(share(words(truth), words(r.markdown)) * 100).toFixed(1)}%, invented numbers: ${inventedNumbers(r.markdown, truth).join(", ") || "none"}`);
    console.log(`  not in vision: ${missing.slice(0, 25).join(" ")}`);
  }
}

main().catch((e) => {
  console.error(String(e).slice(0, 300));
  process.exit(1);
});
