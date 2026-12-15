/**
 * Read-only access to a folder of Markdown notes. Pure file logic, kept apart
 * from the MCP wiring so it can be tested without a server.
 */
import fs from "fs/promises";
import path from "path";

export interface Note {
  /** Path relative to the notes folder, with forward slashes. */
  id: string;
  title: string;
  tags: string[];
  updated_at: string;
  body: string;
}

const NOTE_EXT = /\.(md|markdown|txt)$/i;

/** Resolves `rel` inside `dir`, refusing anything that escapes it. */
export function safeResolve(dir: string, rel: string): string {
  const root = path.resolve(dir);
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`Path is outside the notes folder: ${rel}`);
  }
  return full;
}

/** Reads `title:` and `tags:` from simple front matter, then strips it. */
export function parseNote(id: string, raw: string, mtime: Date): Note {
  let body = raw;
  const meta: Record<string, string> = {};
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    for (const line of fm[1].split(/\r?\n/)) {
      const m = line.match(/^(\w+):\s*(.*)$/);
      if (m) meta[m[1].toLowerCase()] = m[2].trim();
    }
    body = raw.slice(fm[0].length);
  }
  const heading = body.match(/^#\s+(.+)$/m)?.[1];
  const title = meta.title || heading || path.basename(id).replace(NOTE_EXT, "");
  const tags = (meta.tags ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const date = meta.date && !isNaN(Date.parse(meta.date)) ? new Date(meta.date) : mtime;
  return { id, title, tags, updated_at: date.toISOString(), body: body.trim() };
}

async function walk(dir: string, root: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full, root)));
    else if (NOTE_EXT.test(e.name)) out.push(path.relative(root, full).split(path.sep).join("/"));
  }
  return out.sort();
}

export async function readNote(dir: string, id: string): Promise<Note> {
  const full = safeResolve(dir, id);
  const [raw, stat] = await Promise.all([fs.readFile(full, "utf8"), fs.stat(full)]);
  return parseNote(id, raw, stat.mtime);
}

/** Every note, newest first. A missing folder is an empty list, not an error. */
export async function listNotes(dir: string): Promise<Note[]> {
  const ids = await walk(path.resolve(dir), path.resolve(dir));
  const notes = await Promise.all(ids.map((id) => readNote(dir, id)));
  return notes.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** Notes whose title, tags or body contain every word of the query. */
export async function searchNotes(dir: string, query: string, limit = 5): Promise<Note[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const notes = await listNotes(dir);
  return notes
    .filter((n) => {
      const hay = `${n.title} ${n.tags.join(" ")} ${n.body}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .slice(0, limit);
}

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/**
 * Splits a note at its `#` and `##` headings, so a long note becomes several
 * small items (one embedding each) instead of one oversized one. Each section
 * keeps its parent `#` heading in the title. A note with no headings stays whole.
 */
export function splitSections(note: Note): Note[] {
  const lines = note.body.split("\n");
  const out: Note[] = [];
  let h1 = "";
  let h2 = "";
  let buf: string[] = [];
  const flush = () => {
    const body = buf.join("\n").trim();
    buf = [];
    if (!body || (!h1 && !h2)) {
      if (body) out.push({ ...note, id: `${note.id}#intro`, body });
      return;
    }
    const title = [h1, h2].filter(Boolean).join(" — ");
    out.push({ ...note, id: `${note.id}#${[slug(h1), slug(h2)].filter(Boolean).join("/")}`, title, body });
  };
  for (const line of lines) {
    const m1 = line.match(/^#\s+(.+)$/);
    const m2 = line.match(/^##\s+(.+)$/);
    if (m1 || m2) {
      flush();
      if (m1) {
        h1 = m1[1].trim();
        h2 = "";
      } else h2 = m2![1].trim();
    } else buf.push(line);
  }
  flush();
  return out.length > 1 ? out : [note];
}
