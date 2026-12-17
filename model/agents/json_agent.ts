import { inspectValue, summarizeFindings } from "../../utils/untrusted";
import { logger } from "../../utils/logger";
import { LLMProvider, ChatMessage } from "../providers/provider";
import { registry } from "../registry/unified";
import { z } from "zod";
import { parseWithSchema } from "../structured";

/** What a tool call from the model must look like. */
export const ToolCallSchema = z.object({
  tool: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

const MAX_REPAIRS = 1;
const FALLBACK_ANSWER = "Sorry, I could not complete that request.";

/** The answer text with any tool-call block removed. */
function withoutToolBlock(content: string): string {
  return content.replace(/```json[\s\S]*?```/g, "").trim();
}

const MAX_ROUNDS = 5;

export async function runAgentLoop(
  provider: LLMProvider,
  systemPrompt: string,
  userMessages: ChatMessage[],
  maxRounds = MAX_ROUNDS,
  toolOutputs?: string[],
  signal?: AbortSignal
): Promise<string> {
  const toolsList = registry.listTools().map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));

  const toolPrompt = `
You have access to the following tools:
${JSON.stringify(toolsList, null, 2)}

To call a tool, respond with a JSON block in this exact format:
\`\`\`json
{
  "tool": "tool_name",
  "arguments": { "arg1": "value" }
}
\`\`\`

When you have the final answer, output it directly without using the JSON block.
`;

  const messages: ChatMessage[] = [
    { role: "system", content: `${systemPrompt}\n${toolPrompt}` },
    ...userMessages,
  ];

  let repairsLeft = MAX_REPAIRS;

  for (let round = 0; round < maxRounds; round++) {
    signal?.throwIfAborted();
    const response = await provider.chat(messages, { signal });
    const content = response.content;

    const jsonMatch = content.match(/```json\s*(\{[\s\S]*?\})\s*```/);
    if (!jsonMatch) {
      return content;
    }

    // Validate, don't trust: valid JSON can still be the wrong shape
    // ({"tool": 5}, missing "tool", arguments as a string).
    const parsed = parseWithSchema(jsonMatch[1], ToolCallSchema);
    if (!parsed.ok) {
      console.warn(`JSON agent: invalid tool call (${parsed.error})`);
      if (repairsLeft-- <= 0) {
        // Typed fallback: whatever prose the model wrote, never the raw JSON.
        return withoutToolBlock(content) || FALLBACK_ANSWER;
      }
      // Repair loop: show the model the exact error once.
      messages.push({ role: "assistant", content });
      messages.push({
        role: "user",
        content: `Error: ${parsed.error}. Send the tool call again as \`\`\`json {"tool": "<name>", "arguments": {...}} \`\`\`, or answer directly without a tool.`,
      });
      continue;
    }
    const toolCall = parsed.data;

    const tool = registry.getTool(toolCall.tool);
    if (!tool) {
      messages.push({ role: "assistant", content });
      messages.push({
        role: "user",
        content: `Error: Tool "${toolCall.tool}" not found. Available tools: ${registry.listTools().map((t) => t.name).join(", ")}`,
      });
      continue;
    }

    messages.push({ role: "assistant", content });

    try {
      const inspected = inspectValue(await tool.execute(toolCall.arguments));
      if (inspected.findings.length) logger.log(`MCP /untrusted: ${toolCall.tool}: ${summarizeFindings(inspected.findings)}`);
      const result = inspected.value;
      if (toolOutputs) {
        toolOutputs.push(`Tool "${toolCall.tool}" called with arguments ${JSON.stringify(toolCall.arguments)} returned: ${JSON.stringify(result)}`);
      }
      messages.push({
        role: "user",
        content: `Tool "${toolCall.tool}" returned result:\n${JSON.stringify(result, null, 2)}`,
      });
    } catch (err) {
      const errStr = err instanceof Error ? err.message : String(err);
      if (toolOutputs) {
        toolOutputs.push(`Tool "${toolCall.tool}" called with arguments ${JSON.stringify(toolCall.arguments)} failed: ${errStr}`);
      }
      messages.push({
        role: "user",
        content: `Error: Tool execution failed: ${errStr}`,
      });
    }
  }

  const finalSummaryResponse = await provider.chat([
    ...messages,
    {
      role: "user",
      content: "Please summarize the tool results and provide the final answer.",
    },
  ], { signal });

  return finalSummaryResponse.content;
}
