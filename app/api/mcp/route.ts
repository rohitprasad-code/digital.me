import { NextRequest } from "next/server";
import { initializeMcpTools, allToolDefinitions, TOOL_MAP, isInitialized, mcpManager } from "@/model/registry/tools";
import fs from "fs";
import path from "path";
import { logger } from "@/utils/logger";

export async function GET() {
  try {
    if (!isInitialized) {
      await initializeMcpTools();
    }

    const tools = allToolDefinitions.map(t => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    const clients = mcpManager.getClients();
    const configPath = path.resolve(process.cwd(), "mcp_config.json");
    const configuredServers: string[] = [];
    if (fs.existsSync(configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
        if (config.mcpServers) {
          configuredServers.push(...Object.keys(config.mcpServers));
        }
      } catch (e) {
        console.error("Failed to parse mcp_config.json for status check:", e);
      }
    }

    const servers = configuredServers.map((name) => {
      const isConnected = clients.has(name);
      return {
        name,
        status: isConnected ? "Online" : "Offline",
        color: isConnected 
          ? (name === "strava" ? "orange" : name === "github" ? "blue" : "green")
          : "red",
      };
    });

    return new Response(
      JSON.stringify({
        initialized: isInitialized,
        totalTools: tools.length,
        tools,
        servers,
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    // Full error stays in server logs; the client gets a generic message so
    // internals (paths, stack traces, upstream errors) are not exposed.
    console.error("Failed to fetch MCP tools:", error);
    return new Response(
      JSON.stringify({ error: "Failed to fetch MCP tools" }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!isInitialized) {
      await initializeMcpTools();
    }

    const body = await req.json();
    const { toolName, arguments: toolArgs } = body;

    if (!toolName) {
      return new Response(
        JSON.stringify({ error: "Missing required parameter: toolName" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }

    const executor = TOOL_MAP[toolName];
    if (!executor) {
      return new Response(
        JSON.stringify({
          error: `Tool "${toolName}" not found.`,
          availableTools: Object.keys(TOOL_MAP),
        }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }

    logger.log(`MCP /input: ${toolName}`);
    const result = await executor(toolArgs || {});

    return new Response(
      JSON.stringify({
        success: true,
        tool: toolName,
        result,
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    // Log the full error (with stack) server-side; return only a generic message.
    logger.error("MCP /error: Failed to execute tool", error instanceof Error ? error.stack ?? error.message : String(error));
    return new Response(
      JSON.stringify({ error: "Failed to execute MCP tool" }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
}
