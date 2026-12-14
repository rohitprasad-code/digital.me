/**
 * Which tool does the model pick? Sends each question in eval/tool_cases.json
 * with every registered tool and records the first tool call (or "none").
 * "none" cases are facts already in memory: calling a tool there is wasted.
 *   npx tsx -r dotenv/config eval/tool_choice.ts dotenv_config_path=.env.local
 * TOOL_OVERRIDES=off measures the MCP servers' own descriptions.
 */
import { readFileSync } from "node:fs";
import type { ChatCompletionTool } from "groq-sdk/resources/chat/completions";
import { withRetry } from "../utils/retry";
import { initializeMcpTools, toolSchemas } from "../model/registry/tools";
import { getGroqClient, groqModelSelector, reasoningEffortFor } from "../model/providers/groq/model_selector";

const SYSTEM =
  "You are Rohit Prasad's digital twin and answer as him. Facts about his past (jobs, education, projects, old activities) are given to you in context, so don't look those up. Use a tool only for live data: recent activity, current status, his GitHub repos, or public web information.";

const PAUSE_MS = Number(process.env.TOOL_EVAL_PAUSE_MS ?? 25000);

interface Case { q: string; tool: string | string[] }

export function isCorrect(picked: string, expected: string | string[]): boolean {
  return (Array.isArray(expected) ? expected : [expected]).includes(picked);
}

async function main() {
  const cases: Case[] = JSON.parse(readFileSync("eval/tool_cases.json", "utf8"));
  await initializeMcpTools();
  const groq = getGroqClient();
  const model = await groqModelSelector.resolve();
  console.log(`model: ${model}`);
  let right = 0;
  for (const c of cases) {
    const res = await withRetry(() => groq.chat.completions.create({
      model,
      temperature: 0,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: c.q }],
      tools: toolSchemas as unknown as ChatCompletionTool[],
      tool_choice: "auto",
      ...reasoningEffortFor(model),
    }));
    const picked = res.choices[0]?.message?.tool_calls?.[0]?.function?.name ?? "none";
    const ok = isCorrect(picked, c.tool);
    right += ok ? 1 : 0;
    // Every call sends all tool schemas (~3k tokens); stay under Groq's per-minute limit.
    await new Promise((r) => setTimeout(r, PAUSE_MS));
    console.log(`${ok ? "✓" : "✗"} ${c.q} -> ${picked}${ok ? "" : ` (want ${[c.tool].flat().join(" | ")})`}`);
  }
  console.log(`Tool choice (${process.env.TOOL_OVERRIDES === "off" ? "server descriptions" : "overrides"}): ${right}/${cases.length}`);
}

if (process.argv[1]?.endsWith("tool_choice.ts")) main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
