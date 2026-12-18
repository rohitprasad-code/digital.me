/**
 * Load test for the chat route's per-address limit, without spending model
 * tokens: every request carries an over-long message, so one that passes the
 * limit is rejected with 413 by the size check (after taking a token) and one
 * over the limit gets 429.
 *
 *   npx tsx scripts/load_test.ts [--url http://localhost:7002/api/chat] [--n 100] [--concurrency 20] [--ip 203.0.113.7]
 *
 * Sends X-Viewer: public, so a dev server without ADMIN_TOKEN still applies
 * visitor limits.
 */
const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : d;
};

async function main() {
  const url = arg("--url", "http://localhost:7002/api/chat");
  const n = Number(arg("--n", "100"));
  const concurrency = Number(arg("--concurrency", "20"));
  const ip = arg("--ip", "203.0.113.7");
  const body = JSON.stringify({ messages: [{ role: "user", content: "x".repeat(5000) }] });
  const counts: Record<string, number> = {};
  const retryAfter = new Set<string>();
  let next = 0;
  const started = Date.now();
  async function worker() {
    while (next < n) {
      next++;
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-viewer": "public", "x-forwarded-for": ip },
        body,
      });
      counts[res.status] = (counts[res.status] ?? 0) + 1;
      if (res.status === 429) retryAfter.add(res.headers.get("retry-after") ?? "none");
      await res.text();
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const ms = Date.now() - started;
  console.log(`${n} requests from ${ip}, ${concurrency} at a time, in ${ms} ms (${Math.round((n / ms) * 1000)} req/s)`);
  console.log(`status counts: ${JSON.stringify(counts)}; Retry-After values: ${[...retryAfter].join(", ")}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
