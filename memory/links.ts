import crypto from "crypto";
import dns from "dns/promises";
import fs from "fs/promises";
import net from "net";
import path from "path";
import { getLinks, saveLinks, linksDir, type LinkEntry } from "../utils/workspace";
import { ingestNow, forgetFile } from "./knowledge";

const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

/** True for loopback, private, link-local and other addresses a pasted link must not reach. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

/** Accepts only public http(s) URLs; resolves the host so a name can't point at a private address. */
export async function checkUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https links are supported");
  if (url.username || url.password) throw new Error("Links with credentials are not supported");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new Error("Local addresses are not allowed");
  }
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (addresses.some(isPrivateAddress)) throw new Error("Private network addresses are not allowed");
  return url;
}

/** Picks the stored file type from the response and URL. */
export function extensionFor(contentType: string, url: URL): string | null {
  const type = contentType.split(";")[0].trim().toLowerCase();
  const pathname = url.pathname.toLowerCase();
  if (type === "application/pdf" || pathname.endsWith(".pdf")) return ".pdf";
  if (type === "text/markdown" || pathname.endsWith(".md") || pathname.endsWith("llms.txt") || pathname.endsWith("llms-full.txt")) return ".md";
  if (type === "text/html" || type === "application/xhtml+xml") return ".html";
  if (type === "application/json" || pathname.endsWith(".json")) return ".json";
  if (type.startsWith("text/")) return ".txt";
  return null;
}

function titleFrom(body: string, ext: string, url: URL): string {
  if (ext === ".html") {
    const m = body.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
    if (m) return m[1].trim().replace(/\s+/g, " ");
  }
  if (ext === ".md") {
    const m = body.match(/^#\s+(.{1,200})$/m);
    if (m) return m[1].trim();
  }
  return url.hostname + (url.pathname === "/" ? "" : url.pathname);
}

async function readCapped(res: Response): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new Error(`Too large (${Math.round(declared / 1024)} KB, limit ${MAX_BYTES / 1024 / 1024} MB)`);
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`Too large (over ${MAX_BYTES / 1024 / 1024} MB)`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/** Fetches a link into the knowledge folder. Redirects are followed by hand so each hop is checked. */
export async function fetchLink(raw: string): Promise<{ url: URL; file: string; title: string; bytes: number }> {
  let url = await checkUrl(raw);
  let res: Response | undefined;
  for (let hop = 0; hop < 5; hop++) {
    res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "digital-me-link-fetcher", Accept: "text/html,text/markdown,text/plain,application/json,application/pdf" },
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      url = await checkUrl(new URL(location, url).toString());
      continue;
    }
    break;
  }
  if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? "error"}`);
  const ext = extensionFor(res.headers.get("content-type") || "", url);
  if (!ext) throw new Error(`Unsupported content type: ${res.headers.get("content-type") || "unknown"}`);
  const body = await readCapped(res);
  if (body.length === 0) throw new Error("The page was empty");
  const file = `link-${crypto.createHash("sha1").update(raw.trim()).digest("hex").slice(0, 12)}${ext}`;
  await fs.mkdir(linksDir(), { recursive: true });
  await fs.writeFile(path.join(linksDir(), file), body);
  const title = ext === ".pdf" ? titleFrom("", ext, url) : titleFrom(body.toString("utf8"), ext, url);
  return { url, file, title, bytes: body.length };
}

/** Adds a link (or re-fetches one already added): fetch, replace its old chunks, embed. */
export async function addOrRefreshLink(raw: string): Promise<LinkEntry> {
  const links = getLinks();
  const existing = links.find((l) => l.url === raw.trim());
  const entry: LinkEntry = existing ?? {
    id: crypto.randomUUID(),
    url: raw.trim(),
    title: raw.trim(),
    file: "",
    addedAt: new Date().toISOString(),
    status: "ok",
  };
  try {
    const fetched = await fetchLink(raw);
    if (entry.file && entry.file !== fetched.file) {
      await forgetFile(entry.file);
      await fs.rm(path.join(linksDir(), entry.file), { force: true });
    }
    await forgetFile(fetched.file);
    await ingestNow(path.join(linksDir(), fetched.file));
    Object.assign(entry, { file: fetched.file, title: fetched.title, bytes: fetched.bytes, fetchedAt: new Date().toISOString(), status: "ok", error: undefined });
  } catch (err) {
    Object.assign(entry, { status: "error", error: err instanceof Error ? err.message : String(err), fetchedAt: new Date().toISOString() });
  }
  const latest = getLinks().filter((l) => l.id !== entry.id);
  saveLinks([...latest, entry]);
  return entry;
}

export async function removeLink(id: string): Promise<boolean> {
  const links = getLinks();
  const entry = links.find((l) => l.id === id);
  if (!entry) return false;
  if (entry.file) {
    await forgetFile(entry.file);
    await fs.rm(path.join(linksDir(), entry.file), { force: true });
  }
  saveLinks(links.filter((l) => l.id !== id));
  return true;
}
