import { describe, it, expect } from "vitest";
import { relevantServers, toolBelongsTo } from "../memory/agent_gate";

const SERVERS = ["strava", "github", "web-search", "presence-monitor", "smart-home", "notes"];

describe("agent gate", () => {
  it.each([
    ["What did I commit to digital.me this week?", ["github"]],
    ["Are you on a call right now?", ["presence-monitor"]],
    ["What's the weather in Pune today?", ["web-search"]],
    ["How many km have you run this year?", ["strava"]],
    ["Is the bedroom lamp on?", ["smart-home"]],
    ["What's in my notes about MCP?", ["notes"]],
  ])("sends %s to the agent with %j", (q, servers) => {
    expect(relevantServers(SERVERS, q)).toEqual(servers);
  });

  it.each([
    "Where do you work right now?",
    "What projects have you built?",
    "What's your longest run?",
    "Why did you leave Google?",
    "Who is your manager at TCS?",
    "What's your home address?",
    "Which code editors do you use?",
  ])("keeps %s in the workflow", (q) => {
    expect(relevantServers(SERVERS, q)).toEqual([]);
  });

  it("never picks a server it has no rule for", () => {
    expect(relevantServers(["calendar"], "what's on my calendar today?")).toEqual([]);
  });

  it("matches tools to servers by their namespaced prefix", () => {
    expect(toolBelongsTo("presence_monitor_get_presence_status", ["presence-monitor"])).toBe(true);
    expect(toolBelongsTo("github_list_commits", ["strava"])).toBe(false);
  });
});
