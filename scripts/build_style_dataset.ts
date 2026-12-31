/**
 * Builds a chat-format dataset for a style (voice) fine-tune from the owner's
 * own writing. Facts stay in RAG; this only teaches how the owner writes.
 *
 *   npx tsx -r dotenv/config scripts/build_style_dataset.ts dotenv_config_path=.env.local \
 *     --src data/finetune/raw [--src more/] [--out data/finetune] [--no-llm] [--pause 2] [--limit 0]
 *
 * 1. Reads .md and .txt files and cuts them into prose passages of 40–350 words
 *    (code blocks, tables and front matter dropped, sections kept together).
 * 2. Writes a question each passage would answer: by default with a Groq model
 *    (GROQ_SMALL_MODEL), or from the section heading with --no-llm.
 * 3. Removes personal data and secrets (utils/redact); a passage that had any
 *    is dropped, not trained on with placeholders.
 * 4. Removes exact and near duplicates (word 5-gram Jaccard >= 0.8).
 * 5. Splits 90/10 into train.jsonl and val.jsonl by a hash of the reply, so a
 *    passage stays on the same side across runs.
 *
 * Output lines: {"messages":[{"role":"system",...},{"role":"user",...},{"role":"assistant",...}]}.
 * data/ is gitignored, so the dataset never lands in the repo.
 */
import { createHash } from "crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "fs";
import path from "path";
import { stripHtmlComments } from "../utils/html_comments";
import { redact } from "../utils/redact";

export const SYSTEM = "You are the owner of this site, answering a visitor in your own voice.";
export const MIN_WORDS = 40;
export const MAX_WORDS = 350;

export interface Passage {
  source: string;
  heading: string;
  text: string;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Prose passages from one markdown or text document. */
export function passages(doc: string, source: string): Passage[] {
  const body = stripHtmlComments(
    doc
      .replace(/^---\n[\s\S]*?\n---\n/, "") // front matter
      .replace(/```[\s\S]*?```/g, "") // code blocks
      .replace(/^\s*\|.*\|\s*$/gm, ""), // table rows
  )
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"); // links → their text
  const out: Passage[] = [];
  let heading = "";
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    buf = [];
    if (!text) return;
    // Long sections are cut at paragraph breaks into pieces under MAX_WORDS.
    let piece: string[] = [];
    const emit = () => {
      const t = piece.join("\n\n").trim();
      piece = [];
      if (words(t).length >= MIN_WORDS) out.push({ source, heading, text: t });
    };
    for (const para of text.split(/\n\s*\n/)) {
      if (words([...piece, para].join(" ")).length > MAX_WORDS && piece.length) emit();
      if (words(para).length <= MAX_WORDS) piece.push(para.trim());
    }
    emit();
  };
  for (const line of body.split("\n")) {
    const h = /^#{1,6}\s+(.+)$/.exec(line);
    if (h) {
      flush();
      heading = h[1].replace(/[*_`]/g, "").trim();
    } else buf.push(line);
  }
  flush();
  return out;
}

/** Redacted text, or null when the passage held personal data or secrets. */
export function scrub(text: string): string | null {
  const cleaned = redact(text);
  return cleaned === text ? text : null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

function shingles(s: string, n = 5): Set<string> {
  const w = norm(s).split(" ");
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  if (!out.size) out.add(w.join(" "));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter || 1);
}

/** Keeps the first of each group of exact or near duplicates. */
export function dedupe<T extends { text: string }>(items: T[], threshold = 0.8): T[] {
  const kept: { item: T; sh: Set<string> }[] = [];
  const exact = new Set<string>();
  for (const item of items) {
    const key = norm(item.text);
    if (exact.has(key)) continue;
    const sh = shingles(item.text);
    if (kept.some((k) => jaccard(k.sh, sh) >= threshold)) continue;
    exact.add(key);
    kept.push({ item, sh });
  }
  return kept.map((k) => k.item);
}

/** Stable 90/10 split: the same reply always lands on the same side. */
export function isValidation(text: string, share = 0.1): boolean {
  const h = createHash("sha256").update(norm(text)).digest();
  return h.readUInt32BE(0) / 0xffffffff < share;
}

export function headingQuestion(p: Passage): string {
  const h = p.heading.replace(/^\d+[.)]\s*/, "").replace(/^Q\d*[.:]\s*/i, "").trim();
  if (!h) return "Tell me more about that.";
  if (h.endsWith("?")) return h;
  return `What can you tell me about ${h.charAt(0).toLowerCase()}${h.slice(1)}?`;
}

export function toExample(question: string, reply: string) {
  return {
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: question },
      { role: "assistant", content: reply },
    ],
  };
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listFiles(p));
    else if (/\.(md|txt)$/i.test(name)) out.push(p);
  }
  return out;
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const args = (name: string) => process.argv.flatMap((a, i) => (a === name ? [process.argv[i + 1]] : []));

async function llmQuestion(p: Passage): Promise<string> {
  const Groq = (await import("groq-sdk")).default;
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 2 });
  const res = await groq.chat.completions.create({
    model: process.env.GROQ_SMALL_MODEL || "openai/gpt-oss-20b",
    temperature: 0.3,
    max_completion_tokens: 400,
    messages: [
      {
        role: "system",
        content:
          "Write the one question a curious visitor to a personal website might ask that this passage answers well. Plain, natural, under 20 words, no preamble. Do not copy distinctive phrases from the passage. Output only the question.",
      },
      { role: "user", content: `Section: ${p.heading || "(none)"}\n\n${p.text}` },
    ],
  });
  const q = (res.choices[0]?.message?.content ?? "").trim().split("\n")[0].replace(/^["']|["']$/g, "");
  return q.endsWith("?") && words(q).length >= 3 ? q : headingQuestion(p);
}

async function main() {
  const srcs = args("--src");
  if (!srcs.length) throw new Error("give at least one --src folder");
  const outDir = arg("--out") ?? path.join("data", "finetune");
  const useLlm = !process.argv.includes("--no-llm");
  const pauseMs = Number(arg("--pause") ?? 2) * 1000;
  const limit = Number(arg("--limit") ?? 0);

  const files = srcs.flatMap(listFiles);
  const raw = files.flatMap((f) => passages(readFileSync(f, "utf8"), path.relative(process.cwd(), f)));
  let personal = 0;
  const clean = raw.filter((p) => {
    if (scrub(p.text) !== null) return true;
    personal++;
    return false;
  });
  const deduped = dedupe(clean);
  const unique = limit ? deduped.slice(0, limit) : deduped;

  const train: string[] = [];
  const val: string[] = [];
  for (const [i, p] of unique.entries()) {
    const q = useLlm ? await llmQuestion(p).catch(() => headingQuestion(p)) : headingQuestion(p);
    (isValidation(p.text) ? val : train).push(JSON.stringify(toExample(q, p.text)));
    if (useLlm) {
      process.stderr.write(`\r${i + 1}/${unique.length}`);
      if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    }
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "train.jsonl"), train.join("\n") + (train.length ? "\n" : ""));
  writeFileSync(path.join(outDir, "val.jsonl"), val.join("\n") + (val.length ? "\n" : ""));
  const replyWords = unique.map((p) => words(p.text).length);
  const stats = {
    files: files.length,
    passages: raw.length,
    droppedPersonal: personal,
    droppedDuplicates: clean.length - deduped.length,
    examples: unique.length,
    train: train.length,
    val: val.length,
    avgReplyWords: replyWords.length ? Math.round(replyWords.reduce((a, b) => a + b, 0) / replyWords.length) : 0,
    questions: useLlm ? "llm" : "headings",
  };
  writeFileSync(path.join(outDir, "stats.json"), JSON.stringify(stats, null, 2));
  console.log(`\n${JSON.stringify(stats)}`);
}

if (process.argv[1]?.endsWith("build_style_dataset.ts")) main().catch((e) => {
  console.error(e);
  process.exit(1);
});
