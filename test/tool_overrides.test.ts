import { describe, it, expect, afterEach } from "vitest";
import { applyOverride, clampArgs, trimToolOutput, MAX_TOOL_OUTPUT_CHARS } from "../model/registry/tool_overrides";
import { isCorrect } from "../eval/tool_choice";

const tool = {
  description: "Search for GitHub repositories",
  inputSchema: { type: "object", properties: { query: { type: "string" }, perPage: { type: "number" } }, required: ["query"] },
};

describe("tool overrides", () => {
  afterEach(() => delete process.env.TOOL_OVERRIDES);

  it("replaces the description and merges limits into the schema", () => {
    const r = applyOverride(tool, { description: "Better.", properties: { perPage: { minimum: 1, maximum: 20 } } });
    expect(r.description).toBe("Better.");
    expect(r.inputSchema.properties!.perPage).toEqual({ type: "number", minimum: 1, maximum: 20 });
    expect(r.inputSchema.required).toEqual(["query"]);
  });

  it("keeps the server's original when TOOL_OVERRIDES=off", () => {
    process.env.TOOL_OVERRIDES = "off";
    expect(applyOverride(tool, { description: "Better." }).description).toBe("Search for GitHub repositories");
  });

  it("clamps numbers to the schema limits", () => {
    const schema = { properties: { perPage: { minimum: 1, maximum: 20 } } };
    expect(clampArgs({ perPage: 100, query: "x" }, schema)).toEqual({ perPage: 20, query: "x" });
    expect(clampArgs({ perPage: 0 }, schema)).toEqual({ perPage: 1 });
  });

  it("keeps only the listed fields of each item", () => {
    const raw = JSON.stringify({ total_count: 1, items: [{ full_name: "a/b", owner: { login: "a" }, node_id: "x", commit: { message: "fix\n\nbody" } }] });
    expect(JSON.parse(trimToolOutput(raw, ["full_name", "commit.message"]))).toEqual({
      total_count: 1,
      items: [{ full_name: "a/b", "commit.message": "fix" }],
    });
  });

  it("unwraps DuckDuckGo redirect links and caps the length", () => {
    expect(trimToolOutput('"https://duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fpgvector&rut=abc"')).toBe('"https://github.com/pgvector"');
    expect(trimToolOutput("x".repeat(MAX_TOOL_OUTPUT_CHARS + 50)).endsWith("…(truncated)")).toBe(true);
  });

  it("accepts any of several right tools", () => {
    expect(isCorrect("a", ["a", "b"])).toBe(true);
    expect(isCorrect("none", "a")).toBe(false);
  });
});
