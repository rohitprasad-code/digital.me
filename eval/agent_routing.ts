/**
 * Does the router send a question to the agent (tools) only when it needs to?
 *
 * Workflow cases: every question in questions.jsonl (answered from memory) and
 * the tool cases marked "none". Agent cases: tool cases that name a tool; the
 * router must mark that tool's server relevant.
 *
 *   npx tsx eval/agent_routing.ts [--verbose] [--baseline]
 *
 * --baseline uses the old keyword filter (router.isToolRelevant) for comparison.
 */
import fs from "fs";
import { MemoryRouter } from "../memory/router";
import { relevantServers } from "../memory/agent_gate";

interface Case {
  q: string;
  /** Servers that must be relevant; empty means the workflow should answer. */
  need: string[];
  set: string;
}

const servers = Object.keys(JSON.parse(fs.readFileSync("mcp_config.json", "utf8")).mcpServers);
const serverOf = (tool: string) =>
  servers.find((s) => tool.startsWith(`${s.replace(/-/g, "_")}_`)) ?? tool;

const cases: Case[] = [
  ...fs
    .readFileSync("eval/questions.jsonl", "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => ({ q: JSON.parse(l).question as string, need: [], set: "memory" })),
  ...(JSON.parse(fs.readFileSync("eval/tool_cases.json", "utf8")) as { q: string; tool: string | string[] }[]).map(
    (c) => {
      const tools = ([] as string[]).concat(c.tool).filter((t) => t !== "none");
      return { q: c.q, need: [...new Set(tools.map(serverOf))], set: "tools" };
    },
  ),
];

const router = new MemoryRouter(false);
let workflowOk = 0, workflowN = 0, agentOk = 0, agentN = 0, extraServers = 0;
const verbose = process.argv.includes("--verbose");
const baseline = process.argv.includes("--baseline");

for (const c of cases) {
  const picked = baseline
    ? servers.filter((s) => router.isToolRelevant(s, c.q))
    : relevantServers(servers, c.q);
  if (c.need.length === 0) {
    workflowN++;
    if (picked.length === 0) workflowOk++;
    else if (verbose) console.log(`AGENT (not needed) [${picked}] ${c.q}`);
  } else {
    agentN++;
    const ok = c.need.some((s) => picked.includes(s));
    if (ok) agentOk++;
    else if (verbose) console.log(`MISSED [need ${c.need}, got ${picked}] ${c.q}`);
    extraServers += picked.filter((s) => !c.need.includes(s)).length;
  }
}

console.log(
  JSON.stringify({
    workflowKeptOutOfAgent: `${workflowOk}/${workflowN}`,
    agentCasesWithRightServer: `${agentOk}/${agentN}`,
    extraServersOnAgentCases: extraServers,
  }),
);
