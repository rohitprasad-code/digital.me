// A small MCP server for the connection tests. Modes: "ok", "slow" (ready
// after argv[3] ms) and "stuck" (starts but never answers).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const [mode, delay] = process.argv.slice(2);
if (mode === "stuck") {
  process.stdin.resume();
} else {
  if (mode === "slow") await new Promise((r) => setTimeout(r, Number(delay)));
  const server = new McpServer({ name: "test", version: "1.0.0" });
  server.registerTool("pid", { description: "The process id" }, async () => ({ content: [{ type: "text", text: String(process.pid) }] }));
  server.registerTool("secret", { description: "Not allowed" }, async () => ({ content: [{ type: "text", text: "no" }] }));
  await server.connect(new StdioServerTransport());
}
