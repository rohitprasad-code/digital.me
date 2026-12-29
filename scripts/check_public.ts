/**
 * What can a stranger see? Run against a deployment before and after opening
 * it to the internet; exits 1 if anything private answers or it can't serve.
 *   npx tsx scripts/check_public.ts http://localhost:7001
 */
const PRIVATE = [
  "/codes/me.json",
  "/codes/router_config.json",
  "/documents/resume.pdf",
  "/api/hallucinations",
  "/api/report",
  "/api/facts",
  "/api/metrics",
  "/api/settings/profile",
  "/api/settings/mcp",
  "/api/settings/knowledge",
  "/api/settings/links",
  "/api/settings/modes?full=1",
];

/** Memory a visitor must never be listed: activities, live presence, notes. */
export function privateDocuments(docs: { metadata?: Record<string, unknown> }[]): number {
  return docs.filter((d) => {
    const source = String(d.metadata?.source ?? "");
    return d.metadata?.visibility !== "public" || /^(mcp:)?strava|notes|presence/.test(source);
  }).length;
}

/** Cloudflare answered with a bot check, so the request never reached the app and proves nothing about it. */
export const isChallenge = (res: { headers: Headers }) => res.headers.get("cf-mitigated") === "challenge";

async function main() {
  const base = (process.argv[2] ?? "http://localhost:7001").replace(/\/$/, "");
  const failures: string[] = [];
  let reached = 0;
  let skipped = 0;
  const check = (ok: boolean, line: string) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
    if (!ok) failures.push(line);
  };
  /** The response, or null when a bot check answered instead of the app. */
  const get = async (path: string) => {
    const res = await fetch(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    if (isChallenge(res)) {
      skipped++;
      console.log(`skip ${path} (stopped by Cloudflare's bot check, not tested)`);
      await res.body?.cancel();
      return null;
    }
    if (res.status < 500) reached++;
    return res;
  };

  const health = await get("/api/health");
  if (health) check(health.ok, `/api/health ${health.status} ${await health.text()}`.slice(0, 160));
  for (const path of PRIVATE) {
    const res = await get(path);
    if (!res) continue;
    await res.body?.cancel();
    check(res.status >= 400 && res.status < 500, `${path} ${res.status}`);
  }
  const docs = await get("/api/documents");
  if (docs?.ok) {
    const { documents = [] } = (await docs.json()) as { documents?: { metadata?: Record<string, unknown> }[] };
    const hidden = privateDocuments(documents);
    check(hidden === 0, `/api/documents lists ${documents.length} chunk(s), ${hidden} private`);
  } else if (docs) {
    check(docs.status < 500, `/api/documents ${docs.status}`);
  }
  if (!failures.length && !reached) check(false, "no request reached the app");
  if (failures.length) console.log(`\n${failures.length} problem(s): fix these before opening it to the internet.`);
  else if (skipped) console.log(`\nThe app is reachable, but ${skipped} page(s) weren't tested. Run this from your own machine for the full check.`);
  else console.log("\nNothing private is public.");
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[1]?.endsWith("check_public.ts")) {
  main().catch((e) => {
    console.error(String(e));
    process.exit(1);
  });
}
