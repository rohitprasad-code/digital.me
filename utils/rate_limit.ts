/**
 * Limits on the public chat route, per client address:
 *  - a token bucket: RATE_LIMIT_REQUESTS requests, refilled evenly over
 *    RATE_LIMIT_WINDOW_S (default 20 per 10 minutes). Bursts up to the bucket
 *    size are allowed; the average can't exceed the refill rate.
 *  - a daily LLM token quota per address (RATE_LIMIT_DAILY_TOKENS) and one
 *    for everyone together (RATE_LIMIT_GLOBAL_DAILY_TOKENS), counted from the
 *    tokens each answer actually used. Days are UTC. The defaults fit a free
 *    Groq plan (200,000 tokens a day); raise them on a paid one.
 *
 * The owner is never limited. RATE_LIMIT=off turns it all off.
 *
 * State lives in this process by default (RATE_LIMIT_STORE=memory): it's lost
 * on restart and each instance counts separately, so two instances allow
 * twice the limit. RATE_LIMIT_STORE=postgres keeps it in shared tables.
 */
import postgres from "postgres";
import { sameSecret } from "./admin_auth";

export interface LimitConfig {
  enabled: boolean;
  capacity: number;
  refillPerMs: number;
  dailyTokens: number;
  globalDailyTokens: number;
}

export function limitConfig(env: Record<string, string | undefined> = process.env): LimitConfig {
  const num = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);
  const capacity = num(env.RATE_LIMIT_REQUESTS, 20);
  const windowS = num(env.RATE_LIMIT_WINDOW_S, 600);
  return {
    enabled: !["off", "false", "0", "no"].includes((env.RATE_LIMIT ?? "on").toLowerCase()),
    capacity,
    refillPerMs: capacity / (windowS * 1000),
    dailyTokens: num(env.RATE_LIMIT_DAILY_TOKENS, 40_000),
    globalDailyTokens: num(env.RATE_LIMIT_GLOBAL_DAILY_TOKENS, 200_000),
  };
}

export interface Bucket {
  tokens: number;
  updatedAt: number;
}

/** One request against a bucket: refill for the time passed, then take a token if there is one. */
export function take(bucket: Bucket | undefined, now: number, capacity: number, refillPerMs: number) {
  const current = Math.min(capacity, (bucket?.tokens ?? capacity) + (bucket ? (now - bucket.updatedAt) * refillPerMs : 0));
  if (current >= 1) return { allowed: true, bucket: { tokens: current - 1, updatedAt: now }, retryAfterMs: 0 };
  return { allowed: false, bucket: { tokens: current, updatedAt: now }, retryAfterMs: Math.ceil((1 - current) / refillPerMs) };
}

export const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export function msUntilUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

export interface LimitStore {
  take(key: string, now: number, capacity: number, refillPerMs: number): Promise<{ allowed: boolean; retryAfterMs: number }>;
  usage(keys: string[], day: string): Promise<Record<string, number>>;
  addUsage(keys: string[], day: string, tokens: number): Promise<void>;
}

export class MemoryLimitStore implements LimitStore {
  private buckets = new Map<string, Bucket>();
  private used = new Map<string, number>();

  async take(key: string, now: number, capacity: number, refillPerMs: number) {
    const r = take(this.buckets.get(key), now, capacity, refillPerMs);
    this.buckets.set(key, r.bucket);
    if (this.buckets.size > 50_000) this.buckets.delete(this.buckets.keys().next().value!);
    return { allowed: r.allowed, retryAfterMs: r.retryAfterMs };
  }

  async usage(keys: string[], day: string) {
    return Object.fromEntries(keys.map((k) => [k, this.used.get(`${day}|${k}`) ?? 0]));
  }

  async addUsage(keys: string[], day: string, tokens: number) {
    for (const k of keys) this.used.set(`${day}|${k}`, (this.used.get(`${day}|${k}`) ?? 0) + tokens);
    for (const k of this.used.keys()) if (!k.startsWith(day)) this.used.delete(k);
  }
}

/** Shared state: every instance reads and updates the same rows, atomically. */
export class PostgresLimitStore implements LimitStore {
  private ready: Promise<void> | null = null;
  constructor(private db: postgres.Sql) {}

  private init() {
    this.ready ??= (async () => {
      await this.db`CREATE TABLE IF NOT EXISTS rate_buckets (key TEXT PRIMARY KEY, tokens DOUBLE PRECISION NOT NULL, updated_at BIGINT NOT NULL)`;
      await this.db`CREATE TABLE IF NOT EXISTS token_usage (key TEXT NOT NULL, day DATE NOT NULL, tokens BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (key, day))`;
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  async take(key: string, now: number, capacity: number, refillPerMs: number) {
    await this.init();
    // Refill and take in one statement, so two instances can't both spend the last token.
    const rows = await this.db`
      INSERT INTO rate_buckets (key, tokens, updated_at) VALUES (${key}, ${capacity - 1}, ${now})
      ON CONFLICT (key) DO UPDATE SET
        tokens = LEAST(${capacity}::float8, rate_buckets.tokens + (${now} - rate_buckets.updated_at) * ${refillPerMs}::float8) - 1,
        updated_at = ${now}
      WHERE LEAST(${capacity}::float8, rate_buckets.tokens + (${now} - rate_buckets.updated_at) * ${refillPerMs}::float8) >= 1
      RETURNING tokens`;
    if (rows.length) return { allowed: true, retryAfterMs: 0 };
    const [b] = await this.db`SELECT tokens, updated_at FROM rate_buckets WHERE key = ${key}`;
    const current = Math.min(capacity, Number(b.tokens) + (now - Number(b.updated_at)) * refillPerMs);
    return { allowed: false, retryAfterMs: Math.ceil((1 - current) / refillPerMs) };
  }

  async usage(keys: string[], day: string) {
    await this.init();
    const rows = await this.db`SELECT key, tokens FROM token_usage WHERE day = ${day} AND key IN ${this.db(keys)}`;
    return Object.fromEntries(keys.map((k) => [k, Number(rows.find((r) => r.key === k)?.tokens ?? 0)]));
  }

  async addUsage(keys: string[], day: string, tokens: number) {
    await this.init();
    for (const k of keys) {
      await this.db`
        INSERT INTO token_usage (key, day, tokens) VALUES (${k}, ${day}, ${tokens})
        ON CONFLICT (key, day) DO UPDATE SET tokens = token_usage.tokens + ${tokens}`;
    }
  }
}

let store: LimitStore | null = null;

export function limitStore(): LimitStore {
  if (store) return store;
  const url = (process.env.DATABASE_URL || "").replace(/^['"]|['"]$/g, "");
  if (process.env.RATE_LIMIT_STORE === "postgres" && url) {
    store = new PostgresLimitStore(
      postgres(url, { ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : "require", max: 2, idle_timeout: Number(process.env.DB_IDLE_TIMEOUT_S) || 240, onnotice: () => {} }),
    );
  } else {
    store = new MemoryLimitStore();
  }
  return store;
}

/** For tests. */
export function setLimitStore(s: LimitStore | null): void {
  store = s;
}

/**
 * The client's address. Behind Cloudflare (this deployment's tunnel) the
 * CF-Connecting-IP header is set by the proxy; X-Forwarded-For's first entry
 * otherwise. Both can be forged by a client that reaches the app directly.
 *
 * Questions from the portfolio site all come from its server, so they would
 * share one address. That server sends the visitor's own in X-Visitor-IP, which
 * counts only with DIGITAL_ME_PROXY_SECRET in X-Proxy-Secret: anyone else could
 * name a new address each time and never be limited.
 */
export function clientIp(headers: Headers, proxySecret = process.env.DIGITAL_ME_PROXY_SECRET): string {
  const visitor = headers.get("x-visitor-ip")?.trim();
  const sent = headers.get("x-proxy-secret");
  if (visitor && proxySecret && sent && sameSecret(sent, proxySecret)) return visitor;
  return (
    headers.get("cf-connecting-ip") ||
    headers.get("x-real-ip") ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

export type LimitVerdict =
  | { allowed: true }
  | { allowed: false; reason: "requests" | "daily_tokens" | "global_tokens"; retryAfterS: number; message: string };

const GLOBAL = "*";

/** Checks the request bucket and the daily quotas for one address. */
export async function checkLimits(ip: string, cfg = limitConfig(), s = limitStore(), now = Date.now()): Promise<LimitVerdict> {
  const day = utcDay(now);
  const used = await s.usage([ip, GLOBAL], day);
  const untilMidnight = Math.ceil(msUntilUtcMidnight(now) / 1000);
  if (used[GLOBAL] >= cfg.globalDailyTokens) {
    return { allowed: false, reason: "global_tokens", retryAfterS: untilMidnight, message: "The twin has reached its daily limit." };
  }
  if (used[ip] >= cfg.dailyTokens) {
    return { allowed: false, reason: "daily_tokens", retryAfterS: untilMidnight, message: "You've reached today's limit." };
  }
  const t = await s.take(ip, now, cfg.capacity, cfg.refillPerMs);
  if (!t.allowed) {
    return { allowed: false, reason: "requests", retryAfterS: Math.ceil(t.retryAfterMs / 1000), message: "You've sent a lot of messages." };
  }
  return { allowed: true };
}

export async function recordTokens(ip: string, tokens: number, s = limitStore(), now = Date.now()): Promise<void> {
  if (tokens > 0) await s.addUsage([ip, GLOBAL], utcDay(now), tokens);
}
