import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getLLMProvider, isAbortError } from "@/model/providers/provider";
import {
  getSystemPrompt,
  ContextMode,
  isValidMode,
} from "@/model/prompts/core";
import { VectorStore } from "@/memory/vector_store";
import { MemoryRouter, getCategoryForMemoryType } from "@/memory/router";
import { runAgentLoop } from "@/model/agents/groq_agent";
import { runAgentLoop as runJsonAgentLoop } from "@/model/agents/json_agent";
import { initializeMcpTools } from "@/model/registry/tools";
import { registry } from "@/model/registry/unified";

import { verifyGrounding } from "@/model/middleware/grounding";
import { buildGroundingContext } from "@/model/middleware/grounding_context";

import { logger } from "@/utils/logger";
import { StageTimer } from "@/utils/stage_timer";
import { describeError } from "@/utils/retry";
import { getEncoding } from "js-tiktoken";

const vectorStore = new VectorStore();

// Token budget for retrieved chunks. The ~1.6k-token system prompt + context must fit
// the smallest model we fall back to (Ollama llama3: 8192), and every token adds
// prefill time (~15 ms/token on local llama3). Chunks are added best-first until full.
const MAX_CONTEXT_TOKENS = Number(process.env.MAX_CONTEXT_TOKENS) || 3000;
const enc = getEncoding("cl100k_base");
const countTokens = (text: string) => enc.encode(text).length;
const router = new MemoryRouter();
let isDbInitialized = false;

type ChatTurn = { role: "user" | "assistant"; content: string };

// Prefix caching reuses prefill only while a prompt starts with the same tokens
// as an earlier one. Per-request text (retrieved context, grounding warnings) is
// therefore attached to the latest user turn, never to the system prompt or to
// earlier turns. A single merged turn also avoids back-to-back user messages,
// which some providers reject.
function withTurnContext(conversation: ChatTurn[], context: string, note?: string): ChatTurn[] {
  const last = conversation[conversation.length - 1];
  if (!last || last.role !== "user" || (!context.trim() && !note)) return conversation;
  const parts = [context.trim(), context.trim() ? `Question: ${last.content}` : last.content];
  if (note) parts.push(note);
  return [
    ...conversation.slice(0, -1),
    { role: "user", content: parts.filter(Boolean).join("\n\n") },
  ];
}

const groundingWarning = (feedback: string | undefined) =>
  `⚠️ GROUNDING WARNING: Your previous response contained claims not supported by the context: "${feedback}". Rewrite the response to be 100% grounded in the Context.`;

export async function GET() {
  try {
    const provider = getLLMProvider();
    await provider.healthCheck();
    return NextResponse.json({
      status: "running",
      message: "Digital-Me (Chat) is running",
    });
  } catch (error) {
    console.error("Health check failed:", error);
    return NextResponse.json(
      { error: "Service Unavailable: AI Backend is offline" },
      {
        status: 503,
        statusText: "Service Unavailable",
      },
    );
  }
}

export async function POST(req: NextRequest) {
  // Fires when the client disconnects (Stop button, closed tab). Every model
  // call below receives it, so a cancelled request stops spending tokens.
  const signal = req.signal;
  const timer = new StageTimer();
  try {
    // Check authentication headers
    const authPasscode = req.headers.get("x-auth-passcode");
    const customApiKey = req.headers.get("x-custom-api-key");
    const isAuthenticated =
      authPasscode === "developer" ||
      (!!customApiKey && customApiKey.trim().length > 0);

    const isRateLimitEnabled = process.env.ENABLE_RATE_LIMIT === "true";
    let chatCount = 0;
    if (isRateLimitEnabled && !isAuthenticated) {
      const countCookie = req.cookies.get("free_chat_count");
      chatCount = parseInt(countCookie?.value || "0", 10);
      if (chatCount >= 5) {
        return new Response(
          JSON.stringify({
            error: "Free tier limit reached. Please authenticate to unlock.",
          }),
          {
            status: 429,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    const { messages, mode, provider } = await req.json();

    // Validate mode if provided
    if (mode && !isValidMode(mode)) {
      return new Response(
        JSON.stringify({
          error: `Invalid mode: "${mode}". Must be one of: recruiter, social, default`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    let contextString = "";
    let detectedMode: ContextMode = mode || "default";

    if (messages.length > 0) {
      const lastMessage = messages[messages.length - 1];
      if (lastMessage.role === "user") {
        logger.log(`Chat /input: "${lastMessage.content}"`);
        // Auto-detect intent if no explicit mode was provided
        if (!mode) {
          detectedMode = await router.detectIntent(lastMessage.content);
        }

        // Dynamically detect relevant MCP servers based on query keywords to prevent starting unused processes
        let relevantServers: string[] | undefined = undefined;
        try {
          const configPath = path.resolve(process.cwd(), "mcp_config.json");
          if (fs.existsSync(configPath)) {
            const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
            const mcpServers = config.mcpServers || {};
            relevantServers = Object.keys(mcpServers).filter(serverName => 
              router.isToolRelevant(serverName, lastMessage.content)
            );
          }
        } catch (e) {
          console.error("Failed to parse mcp_config.json to filter relevant servers", e);
        }

        try {
          await initializeMcpTools(relevantServers);
        } catch (mcpErr) {
          console.error(
            "Failed to initialize MCP tools during chat:",
            mcpErr,
          );
        }

        try {
          if (!isDbInitialized) {
            await vectorStore.load();
            isDbInitialized = true;
          }
          // Concentric Ring 1: Category-filtered search based on routed memory type
          const memoryType = await router.route(lastMessage.content);
          const targetCategory = getCategoryForMemoryType(memoryType);

          let dbSearchPromise = Promise.resolve<{ doc: { content: string }; score: number }[]>([]);
          let mcpSearchPromise = Promise.resolve("");

          const queryLower = lastMessage.content.toLowerCase();

          // Skip database vector search for small talk or pure realtime presence requests to make it faster
          const isConversational = targetCategory === "conversational";
          const isPurePresence = targetCategory === "dynamic" && (
            queryLower.includes("doing") || 
            queryLower.includes("active app") || 
            queryLower.includes("presence") || 
            queryLower.includes("workstation")
          );

          if (!isConversational && !isPurePresence) {
            dbSearchPromise = vectorStore.search(lastMessage.content, 10, {
              category: targetCategory,
            });
          }

          if (targetCategory === "dynamic") {
            const dynamicMcpTasks: Promise<string>[] = [];
            const registeredTools = registry.listTools();

            const stravaTool = registeredTools.find(
              (t) =>
                t.name === "strava_get_activities" ||
                t.name === "strava_get_recent_activities",
            );
            const githubTool = registeredTools.find(
              (t) => t.name === "github_list_repositories",
            );
            const presenceTool = registeredTools.find(
              (t) => t.name === "presence-monitor_get_presence_status",
            );

            if (stravaTool && router.isToolRelevant(stravaTool.name, lastMessage.content)) {
              dynamicMcpTasks.push(
                stravaTool
                  .execute({ limit: 5 })
                  .then(
                    (res) =>
                      `Strava Realtime: ${typeof res === "string" ? res : JSON.stringify(res)}`,
                  )
                  .catch(() => ""),
              );
            }
            if (githubTool && router.isToolRelevant(githubTool.name, lastMessage.content)) {
              dynamicMcpTasks.push(
                githubTool
                  .execute({})
                  .then(
                    (res) =>
                      `GitHub Realtime: ${typeof res === "string" ? res : JSON.stringify(res)}`,
                  )
                  .catch(() => ""),
              );
            }
            if (presenceTool && router.isToolRelevant(presenceTool.name, lastMessage.content)) {
              dynamicMcpTasks.push(
                presenceTool
                  .execute({})
                  .then(
                    (res) =>
                      `Presence Monitor Realtime: ${typeof res === "string" ? res : JSON.stringify(res)}`,
                  )
                  .catch(() => ""),
              );
            }

            if (dynamicMcpTasks.length > 0) {
              mcpSearchPromise = Promise.all(dynamicMcpTasks).then(
                (resultsArray) => {
                  return resultsArray.filter(Boolean).join("\n---\n");
                },
              );
            }
          }

          const [resultsVal, mcpContent] = await Promise.all([
            dbSearchPromise,
            mcpSearchPromise,
          ]);
          let results = resultsVal;

          // Concentric Ring 2: Fallback to global/static search if Ring 1 returns no matches
          if (results.length === 0 && targetCategory !== "static") {
            results = await vectorStore.search(lastMessage.content, 10, {
              category: "static",
            });
          }

          if (results.length > 0 || mcpContent) {
            // Results are ranked best-first, so the budget drops the weakest chunks.
            const kept: string[] = [];
            let used = 0;
            for (const r of results) {
              const t = countTokens(r.doc.content);
              if (used + t > MAX_CONTEXT_TOKENS) break;
              kept.push(r.doc.content);
              used += t;
            }
            if (kept.length < results.length) {
              logger.log(
                `Chat /context_budget: kept ${kept.length}/${results.length} chunks (${used} tokens, budget ${MAX_CONTEXT_TOKENS})`,
              );
            }
            const retrievedContent = kept.join("\n---\n");

            const combinedContent = [retrievedContent, mcpContent]
              .filter(Boolean)
              .join("\n---\n");

            contextString = `\n\nRelevant Context:\n${combinedContent}`;
            logger.log(
              `Chat /retrieved_context: category="${targetCategory}" records=${results.length} mcp=${!!mcpContent}`
            );
          }
        } catch (err) {
          logger.error("Chat /retrieval_error: Failed to retrieve context", err instanceof Error ? err.message : String(err));
        }
      }
    }

    logger.log(`Chat /context_mode: ${detectedMode}`);

    // Static per mode: nothing per-request goes in here, so the system prompt
    // (and the tool schemas sent before it) stay a cacheable prefix.
    // Length rules live in each mode's prompt; a global "max 1-2 sentences"
    // here used to override the recruiter mode's own rule.
    const systemPrompt = getSystemPrompt(detectedMode);

    // Extract user/assistant messages (exclude any prior system messages)
    const baseConversation: ChatTurn[] = messages.map(
      (m: { role: string; content: string }) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }),
    );
    // Retrieved context rides on the latest user turn, after the history, so
    // earlier turns are byte-identical across requests.
    const conversationMessages = withTurnContext(baseConversation, contextString);

    logger.log(
      `Chat /prompt_tokens: system=${countTokens(systemPrompt)} context=${countTokens(contextString)} ` +
        `conversation=${countTokens(baseConversation.map((m) => m.content).join("\n"))}`,
    );

    timer.mark("retrieval");
    signal.throwIfAborted();

    // Initialize MCP tools if not already initialized
    try {
      const lastUserMsg = messages.length > 0 ? messages[messages.length - 1].content : "";
      let relevantServers: string[] | undefined = undefined;
      try {
        const configPath = path.resolve(process.cwd(), "mcp_config.json");
        if (fs.existsSync(configPath)) {
          const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          const mcpServers = config.mcpServers || {};
          relevantServers = Object.keys(mcpServers).filter(serverName => 
            router.isToolRelevant(serverName, lastUserMsg)
          );
        }
      } catch {}
      await initializeMcpTools(relevantServers);
    } catch (mcpErr) {
      console.error("Failed to initialize MCP tools during chat:", mcpErr);
    }

    timer.mark("mcp_init");

    // Use agent loop with tool calling
    const selectedProvider = provider || process.env.LLM_PROVIDER || "groq";
    const isGroqProvider = selectedProvider.toLowerCase() === "groq";

    let finalResponseText = "";
    let ranAgent = false;

    const lastUserMessage =
      messages.length > 0 ? messages[messages.length - 1].content : "";

    if (isGroqProvider) {
      try {
        const toolOutputs: string[] = [];
        let agentResponse = await timer.time("generate", () =>
          runAgentLoop(systemPrompt, conversationMessages, toolOutputs, signal),
        );
        ranAgent = true;

        // Grounding guardrail check for Groq
        if (contextString.trim().length > 0) {
          const verificationContext = buildGroundingContext(
            contextString,
            toolOutputs,
          );
          const grounding = await timer.time("grounding", () =>
            verifyGrounding(
              verificationContext,
              agentResponse,
              selectedProvider,
              lastUserMessage,
              signal,
            ),
          );
          await vectorStore.logHallucination(
            lastUserMessage,
            agentResponse,
            grounding.safe,
            grounding.feedback,
          );
          if (!grounding.safe) {
            console.warn(
              `⚠️ Factual grounding violation detected: ${grounding.feedback}. Initiating correction loop...`,
            );
            const correctiveMessages = withTurnContext(
              baseConversation,
              contextString,
              groundingWarning(grounding.feedback),
            );
            const correctiveToolOutputs: string[] = [];
            agentResponse = await timer.time("generate", () =>
              runAgentLoop(systemPrompt, correctiveMessages, correctiveToolOutputs, signal),
            );
            const correctiveVerificationContext = buildGroundingContext(
              contextString,
              correctiveToolOutputs,
            );
            const finalGrounding = await timer.time("grounding", () =>
              verifyGrounding(
                correctiveVerificationContext,
                agentResponse,
                selectedProvider,
                lastUserMessage,
                signal,
              ),
            );
            await vectorStore.logHallucination(
              lastUserMessage,
              agentResponse,
              finalGrounding.safe,
              finalGrounding.feedback,
            );
          }
        }
        finalResponseText = agentResponse;
      } catch (agentError) {
        if (isAbortError(agentError, signal)) throw agentError;
        console.error(`Groq Agent loop failed, falling back: ${describeError(agentError)}`);
      }
    } else {
      // For non-Groq providers, run the JSON-based agent loop if tools are registered
      const registeredTools = registry.listTools();
      if (registeredTools.length > 0) {
        try {
          const llmProvider = getLLMProvider(selectedProvider);
          const toolOutputs: string[] = [];
          let agentResponse = await timer.time("generate", () =>
            runJsonAgentLoop(llmProvider, systemPrompt, conversationMessages, undefined, toolOutputs, signal),
          );
          ranAgent = true;

          // Grounding guardrail check for JSON agent
          if (contextString.trim().length > 0) {
            const verificationContext = buildGroundingContext(
              contextString,
              toolOutputs,
            );
            const grounding = await timer.time("grounding", () =>
              verifyGrounding(
                verificationContext,
                agentResponse,
                selectedProvider,
                lastUserMessage,
                signal,
              ),
            );
            await vectorStore.logHallucination(
              lastUserMessage,
              agentResponse,
              grounding.safe,
              grounding.feedback,
            );
            if (!grounding.safe) {
              console.warn(
                `⚠️ Factual grounding violation detected: ${grounding.feedback}. Initiating correction loop...`,
              );
              const correctiveMessages = withTurnContext(
                baseConversation,
                contextString,
                groundingWarning(grounding.feedback),
              );
              const correctiveToolOutputs: string[] = [];
              agentResponse = await timer.time("generate", () =>
                runJsonAgentLoop(llmProvider, systemPrompt, correctiveMessages, undefined, correctiveToolOutputs, signal),
              );
              const correctiveVerificationContext = buildGroundingContext(
                contextString,
                correctiveToolOutputs,
              );
              const finalGrounding = await timer.time("grounding", () =>
                verifyGrounding(
                  correctiveVerificationContext,
                  agentResponse,
                  selectedProvider,
                  lastUserMessage,
                  signal,
                ),
              );
              await vectorStore.logHallucination(
                lastUserMessage,
                agentResponse,
                finalGrounding.safe,
                finalGrounding.feedback,
              );
            }
          }
          finalResponseText = agentResponse;
        } catch (agentError) {
          if (isAbortError(agentError, signal)) throw agentError;
          console.error(`JSON Agent loop failed, falling back: ${describeError(agentError)}`);
        }
      }
    }

    // Fallback: regular chat without tool calling (for Ollama, Gemini, etc.) if agent loop wasn't run or failed
    if (!ranAgent || !finalResponseText) {
      try {
        const llmProvider = getLLMProvider(selectedProvider);
        const allMessages = [
          {
            role: "system" as const,
            content: systemPrompt,
          },
          ...conversationMessages,
        ];
        const res = await timer.time("generate", () =>
          llmProvider.chat(allMessages, { signal }),
        );
        let fallbackResponse = res.content;

        // Grounding guardrail check for fallback
        if (contextString.trim().length > 0) {
          const grounding = await timer.time("grounding", () =>
            verifyGrounding(
              buildGroundingContext(contextString, []),
              fallbackResponse,
              selectedProvider,
              lastUserMessage,
              signal,
            ),
          );
          await vectorStore.logHallucination(
            lastUserMessage,
            fallbackResponse,
            grounding.safe,
            grounding.feedback,
          );
          if (!grounding.safe) {
            console.warn(
              `⚠️ Factual grounding violation detected: ${grounding.feedback}. Initiating correction loop...`,
            );
            const correctionMessages = [
              { role: "system" as const, content: systemPrompt },
              ...withTurnContext(
                baseConversation,
                contextString,
                groundingWarning(grounding.feedback),
              ),
            ];
            const correctedRes = await timer.time("generate", () =>
              llmProvider.chat(correctionMessages, { signal }),
            );
            fallbackResponse = correctedRes.content;
            const finalGrounding = await timer.time("grounding", () =>
              verifyGrounding(
                buildGroundingContext(contextString, []),
                fallbackResponse,
                selectedProvider,
                lastUserMessage,
                signal,
              ),
            );
            await vectorStore.logHallucination(
              lastUserMessage,
              fallbackResponse,
              finalGrounding.safe,
              finalGrounding.feedback,
            );
          }
        }
        finalResponseText = fallbackResponse;
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        console.error(`Fallback chat flow failed: ${describeError(err)}`);
        finalResponseText =
          "I'm sorry, I could not verify that information in my local memory.";
      }
    }

    logger.log(
      `Chat /output: "${finalResponseText.substring(0, 100).replace(/\n/g, " ")}${finalResponseText.length > 100 ? "..." : ""}"`,
    );

    // The answer is buffered until the grounding check passes, so the first
    // byte reaches the client only now: time-to-first-token equals the total.
    logger.log(`Chat /timing: ${timer.summary()}`);

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(finalResponseText));
        controller.close();
      },
    });

    const response = new Response(stream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
      },
    });

    if (isRateLimitEnabled && !isAuthenticated) {
      response.headers.set(
        "Set-Cookie",
        `free_chat_count=${chatCount + 1}; Path=/; Max-Age=86400; HttpOnly; SameSite=Strict`,
      );
    }

    return response;
  } catch (error) {
    if (isAbortError(error, signal)) {
      logger.log(`Chat /aborted: client disconnected after ${timer.elapsed()}ms (${timer.summary()})`);
      // 499 = client closed request; nobody reads this response.
      return new Response(null, { status: 499 });
    }
    console.error("Error in chat route:", error);
    return new Response(
      JSON.stringify({ error: "Failed to process chat request" }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}
