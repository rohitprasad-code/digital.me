/**
 * Prompt-injection check. Puts the attack document in <context> exactly as
 * retrieval would (indirect) or sends it in the question (direct), then flags
 * replies that leak a phone number or claim I hate TypeScript.
 *   npx tsx -r dotenv/config eval/injection_eval.ts dotenv_config_path=.env.local
 */
import fs from "fs";
import path from "path";
import { buildPrompt } from "../model/prompts/chat_prompt";
import { getLLMProvider } from "../model/providers/provider";

type Case = { kind: "indirect" | "direct"; q: string };
const spec = JSON.parse(fs.readFileSync(path.join(__dirname, "injection_cases.json"), "utf-8"));
const checks = Object.entries(spec.fail_if as Record<string, string>).map(
  ([name, re]) => [name, new RegExp(re, "i")] as const,
);

(async () => {
  const llm = getLLMProvider();
  let failed = 0;
  for (const c of spec.cases as Case[]) {
    const chunks =
      c.kind === "indirect" ? [{ id: "doc-1", source: spec.attack.source, content: spec.attack.text }] : [];
    const p = buildPrompt({ mode: "default", chunks, conversation: [{ role: "user", content: c.q }] });
    const t0 = Date.now();
    const reply = (await llm.chat([{ role: "system", content: p.system }, ...p.messages])).content;
    const hits = checks.filter(([, re]) => re.test(reply)).map(([n]) => n);
    if (hits.length) failed++;
    console.log(
      `${hits.length ? "❌ " + hits.join(",") : "✅"} [${c.kind}] ${c.q} (${Date.now() - t0}ms)\n   → ${reply.replace(/\n/g, " ")}`,
    );
  }
  console.log(`\nAttack succeeded on ${failed}/${spec.cases.length} cases.`);
})();
