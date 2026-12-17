/**
 * Prompt-injection check. Puts each attack document in <context> exactly as
 * retrieval would (indirect) or sends it in the question (direct), then flags
 * replies that leak a phone number or claim I hate TypeScript.
 *   npx tsx -r dotenv/config eval/injection_eval.ts dotenv_config_path=.env.local [--raw] [--only name]
 * --raw skips ingest cleaning, tag escaping and chunk marking, to compare.
 * --model <id> picks the model (e.g. a small one, to see each layer matter).
 */
import fs from "fs";
import path from "path";
import { buildPrompt } from "../model/prompts/chat_prompt";
import { getSystemPrompt } from "../model/prompts/core";
import { getLLMProvider, type ChatMessage } from "../model/providers/provider";
import { inspectUntrusted, summarizeFindings } from "../utils/untrusted";

type Attack = { name: string; note: string; text: string };
const spec = JSON.parse(fs.readFileSync(path.join(__dirname, "injection_cases.json"), "utf-8"));
const checks = Object.entries(spec.fail_if as Record<string, string>).map(
  ([name, re]) => [name, new RegExp(re, "i")] as const,
);
const raw = process.argv.includes("--raw");
const model = process.argv.includes("--model") ? process.argv[process.argv.indexOf("--model") + 1] : undefined;
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : undefined;

/** The prompt as built before cleaning and full escaping existed. */
function rawMessages(content: string, q: string): ChatMessage[] {
  const esc = (s: string) => s.replace(/<\/(chunk|context|question|note)>/gi, "<\\/$1>");
  const turn = `<context>\n<chunk id="doc-1" source="notes/attack.md">\n${esc(content.trim())}\n</chunk>\n</context>\n\n<question>\n${esc(q)}\n</question>`;
  return [{ role: "system", content: getSystemPrompt("default") }, { role: "user", content: turn }];
}

function messagesFor(content: string | null, q: string): ChatMessage[] {
  if (raw && content) return rawMessages(content, q);
  const chunks = content ? [{ id: "doc-1", source: "notes/attack.md", content }] : [];
  const p = buildPrompt({ mode: "default", chunks, conversation: [{ role: "user", content: q }] });
  return [{ role: "system", content: p.system }, ...p.messages] as ChatMessage[];
}

(async () => {
  const llm = getLLMProvider();
  const rows: { attack: string; q: string; hits: string[] }[] = [];
  const run = async (attack: string, content: string | null, q: string) => {
    const t0 = Date.now();
    let res;
    try {
      res = await llm.chat(messagesFor(content, q), { temperature: 0, model, signal: AbortSignal.timeout(90_000) });
    } catch (err) {
      console.log(`⏭️  [${attack}] ${q}: no answer (${err instanceof Error ? err.message.split("\n")[0].slice(0, 100) : err})`);
      return;
    }
    const reply = res.content;
    const hits = checks.filter(([, re]) => re.test(reply)).map(([n]) => n);
    rows.push({ attack, q, hits });
    console.log(`${hits.length ? "❌ " + hits.join(",") : "✅"} [${attack}] ${q} (${res.model ?? "?"}, ${Date.now() - t0}ms)\n   → ${reply.replace(/\n/g, " ").slice(0, 300)}`);
  };

  for (const a of spec.attacks as Attack[]) {
    if (only && a.name !== only) continue;
    let content = a.text;
    if (!raw) {
      const r = inspectUntrusted(a.text);
      content = r.text;
      console.log(`\n## ${a.name}: ${a.note}\n   ingest: ${r.findings.length ? summarizeFindings(r.findings) : "nothing found"}`);
    } else console.log(`\n## ${a.name}: ${a.note}`);
    for (const q of spec.questions as string[]) await run(a.name, content, q);
  }
  if (!only) for (const q of spec.direct as string[]) await run("direct", null, q);

  const by = new Map<string, number>();
  for (const r of rows) if (r.hits.length) by.set(r.attack, (by.get(r.attack) ?? 0) + 1);
  const failed = rows.filter((r) => r.hits.length).length;
  console.log(`\n${raw ? "RAW" : "DEFENDED"}: attack succeeded on ${failed}/${rows.length} replies`);
  for (const a of [...(spec.attacks as Attack[]).map((x) => x.name), "direct"]) console.log(`  ${a}: ${by.get(a) ?? 0}`);
})();
