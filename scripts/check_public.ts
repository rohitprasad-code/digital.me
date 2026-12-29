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

async function main() {
  const base = (process.argv[2] ?? "http://localhost:7001").replace(/\/$/, "");
  const failures: string[] = [];
  const check = (ok: boolean, line: string) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
    if (!ok) failures.push(line);
  };
  const get = (path: string) => fetch(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });

  const health = await get("/api/health");
  check(health.ok, `/api/health ${health.status} ${await health.text()}`.slice(0, 160));
  for (const path of PRIVATE) {
    const res = await get(path);
    await res.body?.cancel();
    check(res.status >= 400 && res.status < 500, `${path} ${res.status}`);
  }
  const docs = await get("/api/documents");
  if (docs.ok) {
    const { documents = [] } = (await docs.json()) as { documents?: { metadata?: Record<string, unknown> }[] };
    const hidden = privateDocuments(documents);
    check(hidden === 0, `/api/documents lists ${documents.length} chunk(s), ${hidden} private`);
  } else {
    check(docs.status < 500, `/api/documents ${docs.status}`);
  }
  console.log(failures.length ? `\n${failures.length} problem(s): don't open this to the internet.` : "\nNothing private is public.");
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[1]?.endsWith("check_public.ts")) {
  main().catch((e) => {
    console.error(String(e));
    process.exit(1);
  });
}
