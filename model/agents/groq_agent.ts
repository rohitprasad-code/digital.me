/**
 * Agent Orchestration Loop
 *
 * Manages the back-and-forth between the LLM and tool execution.
 * When the LLM decides to call a tool, the loop:
 *   1. Executes the function via TOOL_MAP
 *   2. Feeds the result back to the LLM
 *   3. Repeats until the LLM produces a final text response
 */

import { inspectValue, summarizeFindings } from "../../utils/untrusted";
import { withRetry, logRetry } from "../../utils/retry";
import {
  TOOL_MAP,
  toolSchemas,
  initializeMcpTools,
  isInitialized,
} from "../registry/tools";
import { DEFAULT_TEMPERATURE } from "../providers/provider";
import { logger } from "../../utils/logger";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "groq-sdk/resources/chat/completions";
import { getGroqClient, reasoningEffortFor } from "../providers/groq/model_selector";
import { withDailyFallback } from "../providers/groq/client";
import { recordModelUsed } from "../providers/fallback";
import { withSpan } from "../../utils/tracing";
import { addUsage } from "../../utils/request_stats";

import {
  loopLimits,
  withTimeout,
  callKey,
  Budget,
  errorResult,
  runSettled,
  toolConcurrency,
  type StopReason,
} from "./loop_guards";

/**
 * Runs the agent loop with tool calling support.
 *
 * @param systemPrompt - The system prompt (includes RAG context)
 * @param userMessages - The conversation history
 * @returns The final text response from the LLM
 */
export async function runAgentLoop(
  systemPrompt: string,
  userMessages: { role: "user" | "assistant"; content: string }[],
  toolOutputs?: string[],
  signal?: AbortSignal,
  /** Keeps only the tools whose names pass; all registered tools by default. */
  toolFilter?: (toolName: string) => boolean,
): Promise<string> {
  if (!isInitialized) {
    await initializeMcpTools();
  }
  const groq = getGroqClient();

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    ...userMessages,
  ];

  const tools = (toolSchemas as unknown as ChatCompletionTool[]).filter(
    (t) => !toolFilter || toolFilter(t.function?.name ?? ""),
  );
  const limits = loopLimits();
  const budget = new Budget(limits.budgetMs);
  const seenCalls = new Set<string>();
  let stop: StopReason = "max_steps";

  for (let round = 0; round < limits.maxSteps; round++) {
    signal?.throwIfAborted();
    if (budget.spent()) {
      stop = "budget";
      break;
    }
    const response = await withSpan(
      "gen_ai.chat",
      { "openinference.span.kind": "LLM", "gen_ai.system": "groq", "agent.round": round + 1, "agent.tools": tools.length },
      async (span) => {
        const res = await withRetry(
          () =>
            // Moves to GROQ_DAILY_FALLBACK_MODEL once the daily token limit is hit.
            withDailyFallback(undefined, (model) =>
              groq.chat.completions.create({
                model,
                messages,
                ...(tools.length > 0 && { tools, tool_choice: "auto" as const }),
                temperature: DEFAULT_TEMPERATURE,
                ...reasoningEffortFor(model),
              }, { signal }),
            ),
          { signal, onRetry: logRetry("groq agent") },
        );
        addUsage({ input: res.usage?.prompt_tokens, output: res.usage?.completion_tokens });
        span.set({
          "gen_ai.response.model": res.model,
          "gen_ai.usage.input_tokens": res.usage?.prompt_tokens,
          "gen_ai.usage.output_tokens": res.usage?.completion_tokens,
          "llm.token_count.prompt": res.usage?.prompt_tokens,
          "llm.token_count.completion": res.usage?.completion_tokens,
          "agent.tool_calls": res.choices[0]?.message?.tool_calls?.map((t) => t.function.name).join(",") || "none",
        });
        return res;
      },
    );

    const choice = response.choices[0];
    const assistantMessage = choice.message;

    // If no tool calls → we have our final answer
    if (
      !assistantMessage.tool_calls ||
      assistantMessage.tool_calls.length === 0
    ) {
      let content = assistantMessage.content || "";
      content = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      recordModelUsed("groq", response.model);
      logger.log(`Agent /stop: answer after ${round} tool rounds`);
      return content;
    }

    // Append the assistant's message (with tool calls) to the conversation
    messages.push(assistantMessage);

    // The same tool with the same arguments again means the model is stuck.
    let repeated = false;

    // Execute tool calls concurrently with batching/limit and timeout protection
    const toolTasks = assistantMessage.tool_calls.map((toolCall) => {
      return async () => {
        const fnName = toolCall.function.name;
        let fnArgs: Record<string, unknown> = {};
        try {
          fnArgs = JSON.parse(toolCall.function.arguments || "{}");
        } catch (e) {
          logger.error(`Failed to parse tool arguments for ${fnName}`, e instanceof Error ? e.message : String(e));
        }

        logger.log(`MCP /input: ${fnName}`);

        const key = callKey(fnName, fnArgs);
        let result: unknown;
        if (seenCalls.has(key)) {
          repeated = true;
          result = { error: `Repeated call: ${fnName} was already called with these arguments. Use the earlier result.` };
        } else {
          seenCalls.add(key);
          try {
            const executor = TOOL_MAP[fnName];
            if (!executor) {
              result = { error: `Unknown tool: ${fnName}` };
            } else {
              // A tool gets its own limit, or whatever is left of the budget.
              const ms = Math.max(1, Math.min(limits.toolTimeoutMs, budget.remaining()));
              result = await withSpan(
                "tool.call",
                { "openinference.span.kind": "TOOL", "tool.name": fnName, "input.value": JSON.stringify(fnArgs), "tool.timeout_ms": ms },
                async (span) => {
                  const out = await withTimeout(executor(fnArgs), ms);
                  span.set({ "output.value": typeof out === "string" ? out : JSON.stringify(out) });
                  return out;
                },
              );
            }
          } catch (error) {
            result = errorResult(error);
          }
        }

        // Tool results come from outside (commits, web pages, notes): strip
        // hidden text and log instruction-like text before the model sees it.
        const inspected = inspectValue(result);
        if (inspected.findings.length) {
          logger.log(`MCP /untrusted: ${fnName}: ${summarizeFindings(inspected.findings)}`);
        }
        const resultStr = JSON.stringify(inspected.value);
        logger.log(
          `MCP /output: ${resultStr.substring(0, 100).replace(/\n/g, " ")}${resultStr.length > 100 ? "..." : ""}`,
        );

        if (toolOutputs) {
          toolOutputs.push(
            `Tool "${fnName}" called with arguments ${JSON.stringify(fnArgs)} returned: ${resultStr}`,
          );
        }

        return {
          role: "tool" as const,
          tool_call_id: toolCall.id,
          content: resultStr,
        };
      };
    });

    // Independent calls from one turn run at the same time. Each settles on
    // its own, so one failure still leaves a result for every tool_call_id.
    const started = Date.now();
    const settled = await runSettled(toolTasks, toolConcurrency());
    logger.log(`Agent /tools: ${toolTasks.length} calls in ${Date.now() - started}ms`);
    settled.forEach((r, i) => {
      messages.push(
        r.status === "fulfilled"
          ? r.value
          : {
              role: "tool" as const,
              tool_call_id: assistantMessage.tool_calls![i].id,
              content: JSON.stringify(errorResult(r.reason)),
            },
      );
    });
    if (repeated) {
      stop = "repeat";
      break;
    }
  }

  logger.log(`Agent /stop: ${stop}, asking for a summary`);

  // Safety: if we hit the max rounds, ask the LLM to summarize
  const fallback = await withRetry(() => withDailyFallback(undefined, (model) => groq.chat.completions.create({
    model,
    temperature: DEFAULT_TEMPERATURE,
    messages: [
      ...messages,
      {
        role: "user",
        content:
          "Please summarize the tool results and give me the final answer.",
      },
    ],
    ...reasoningEffortFor(model),
  }, { signal })), { signal, onRetry: logRetry("groq agent") });

  let fallbackContent =
    fallback.choices[0]?.message?.content ||
    "I could not complete the request.";
  fallbackContent = fallbackContent
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .trim();
  recordModelUsed("groq", fallback.model);
  return fallbackContent;
}
