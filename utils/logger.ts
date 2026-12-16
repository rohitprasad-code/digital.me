import fs from "fs/promises";
import path from "path";
import { redact, redactValue } from "./redact";

export type LogLevel = "ERROR" | "WARN" | "INFO" | "SUCCESS";

// Everything this process prints passes through redact(), so a console.error
// of a provider error or a visitor's message can't leak an email, phone number
// or key into the terminal, Docker logs or a log collector. Also strips the
// leading spaces Next.js puts before HTTP request lines (" GET /" -> "GET /").
export function patchStream(stream: NodeJS.WriteStream, tidy: (s: string) => string) {
  const original = stream.write.bind(stream);
  stream.write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((err?: Error | null) => void),
    callback?: (err?: Error | null) => void,
  ): boolean => {
    const str = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8");
    const cleaned = redact(tidy(str));
    if (typeof encoding === "function") return original(cleaned, encoding);
    return original(cleaned, encoding as BufferEncoding, callback);
  }) as typeof stream.write;
}

const PATCHED = Symbol.for("digital-me.logger.patched");
if (typeof process !== "undefined" && process.stdout && !(process as unknown as Record<symbol, boolean>)[PATCHED]) {
  (process as unknown as Record<symbol, boolean>)[PATCHED] = true;
  patchStream(process.stdout, (s) => s.replace(/^\s+(GET|POST|PUT|DELETE|PATCH)\b/gm, "$1"));
  if (process.stderr) patchStream(process.stderr, (s) => s);
}

/** Days of .logs/logger.log to keep; older lines are dropped once a day. */
function retentionDays(): number {
  const n = Number(process.env.LOG_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

let lastPrune = 0;

/** Drops log lines older than the retention window. Lines without a date are kept. */
export function pruneLogLines(content: string, now: Date, days: number): string {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  return content
    .split("\n")
    .filter((line) => {
      const m = /^\[(\d{4}-\d{2}-\d{2})/.exec(line);
      return !m || m[1] >= cutoff;
    })
    .join("\n");
}

async function pruneOnceADay(logFile: string) {
  if (Date.now() - lastPrune < 86_400_000) return;
  lastPrune = Date.now();
  try {
    const content = await fs.readFile(logFile, "utf-8");
    const kept = pruneLogLines(content, new Date(), retentionDays());
    if (kept.length !== content.length) await fs.writeFile(logFile, kept);
  } catch {
    // No log file yet.
  }
}

async function logToFile(
  level: LogLevel = "INFO",
  message: string,
  metadata: unknown = {},
) {
  try {
    const logsDir = path.resolve(process.cwd(), ".logs");
    await fs.mkdir(logsDir, { recursive: true });

    const logFile = path.join(logsDir, `logger.log`);
    await pruneOnceADay(logFile);
    const timestamp = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
      .format(new Date())
      .replace(", ", " ");

    let logLine = `[${timestamp} IST] [${level}]\t${redact(message)}`;
    if (metadata && typeof metadata === "object" && Object.keys(metadata).length > 0) {
      logLine += ` | Meta: ${JSON.stringify(redactValue(metadata))}`;
    } else if (metadata && typeof metadata !== "object") {
      logLine += ` | Meta: ${redact(String(metadata))}`;
    }
    logLine += "\n";

    await fs.appendFile(logFile, logLine);
  } catch (error) {
    console.error(`Failed to write to logger.log:`, error);
  }
}

export const logger = {
  log: (message: string, ...args: unknown[]) => {
    console.log(message, ...args);
  },
  info: (message: string, metadata: unknown = {}) => {
    console.log(message);
    logToFile("INFO", message, metadata).catch(() => {});
  },
  warn: (message: string, metadata: unknown = {}) => {
    console.warn(message);
    logToFile("WARN", message, metadata).catch(() => {});
  },
  error: (message: string, metadata: unknown = {}) => {
    console.error(message);
    logToFile("ERROR", message, metadata).catch(() => {});
  },
  success: (message: string, metadata: unknown = {}) => {
    console.log(message);
    logToFile("SUCCESS", message, metadata).catch(() => {});
  }
};

export const log = logger;
