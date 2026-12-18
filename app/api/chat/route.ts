import { NextRequest, NextResponse } from "next/server";
import { getLLMProvider, isAbortError } from "@/model/providers/provider";
import { trackModelUsed, describeModelUsed, type ModelUsed } from "@/model/providers/fallback";
import { ContextMode, isValidMode } from "@/model/prompts/core";
import {
  buildPrompt,
  PROMPT_VERSION,
  formatContext,
  type ChatTurn,
  type PromptChunk,
} from "@/model/prompts/chat_prompt";
import { REASONING_NOTE, needsReasoning, stripThinking } from "@/model/prompts/reasoning";
import { VectorStore } from "@/memory/vector_store";
import { checkCitations } from "@/model/middleware/citations";
import { rewriteStandalone } from "@/memory/retrieval/rewrite";
import { MemoryRouter, getCategoryForMemoryType } from "@/memory/router";
import { runAgentLoop } from "@/model/agents/groq_agent";
import { relevantServers as gateServers, toolBelongsTo } from "@/memory/agent_gate";
import { runAgentLoop as runJsonAgentLoop } from "@/model/agents/json_agent";
import { initializeMcpTools } from "@/model/registry/tools";
import { registry } from "@/model/registry/unified";

import { verifyGrounding } from "@/model/middleware/grounding";
import { buildGroundingContext } from "@/model/middleware/grounding_context";

import { logger } from "@/utils/logger";
import { enabledMcpServers } from "@/utils/workspace";
import { compactHistory, SUMMARY_SYSTEM, transcript } from "@/model/history";
import { proposeFactsFrom } from "@/jobs/fact_review";
import { StageTimer } from "@/utils/stage_timer";
import { withTrace, withSpan, type Span } from "@/utils/tracing";
import { newAnswerId, rememberAnswer } from "@/memory/feedback";
import { isIdk, recordAnswer } from "@/memory/quality";
import { withRequestStats, type RequestStats } from "@/utils/request_stats";
import { describeError } from "@/utils/retry";
import { viewerOf } from "@/utils/viewer";
import { canSee, serverVisibility } from "@/memory/visibility";
import { filterOutput } from "@/model/middleware/output_filter";
import { contextBudget, fillBudget } from "@/memory/context_budget";
import { checkInputLimits } from "@/model/middleware/input_limits";
import { cacheMode, indexVersion, lookupExact, lookupSimilar, skipReason, store, type CacheScope } from "@/memory/answer_cache";
import { embedQuery } from "@/model/providers/embeddings";
import { MODERATION_MODEL, replyFor, describeCategories, moderateInput, shouldModerate } from "@/model/middleware/moderation";
import { getEncoding } from "js-tiktoken";

const vectorStore = new VectorStore();

// Retrieved chunks get a token budget per route (memory/context_budget.ts).
// The ~2k-token system prompt + context must also fit the smallest fallback
// model (Ollama llama3: 8192), and every token adds prefill time.
const enc = getEncoding("cl100k_base");
const countTokens = (text: string) => enc.encode(text).length;
const router = new MemoryRouter();
let isDbInitialized = false;

const groundingWarning = (feedback: string | undefined) =>
  `⚠️ GROUNDING WARNING: Your previous response contained claims not supported by the context: "${feedback}". Rewrite the response using only facts from the <profile> and <context>.`;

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
  // One trace per request; the client sends a session id so a conversation's
  // turns can be grouped. Every step below adds itself as a child span.
  const sessionId = (req.headers.get("x-session-id") || "").slice(0, 64) || undefined;
  return withTrace("chat.request", { "session.id": sessionId, "openinference.span.kind": "CHAIN" }, (span) =>
    withRequestStats((stats) => handleChat(req, span, stats)),
  );
}

async function handleChat(req: NextRequest, rootSpan: Span, stats: RequestStats) {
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

    // Size limits first, before anything is embedded or sent to a model.
    const limit = checkInputLimits(messages);
    if (!limit.ok) {
      rootSpan.set({ "chat.rejected": limit.reason });
      logger.log(`Chat /limits: rejected ${limit.reason}`);
      return new Response(JSON.stringify({ error: limit.message, reason: limit.reason }), {
        status: 413,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Who is asking decides what can be retrieved. It comes from credentials,
    // never from the mode picker or the router's persona guess.
    const viewer = viewerOf(req);
    rootSpan.set({ "chat.viewer": viewer });
    const mcpConfigs = enabledMcpServers() as Record<string, Record<string, unknown>>;
    const serverAllowed = (name: string) => canSee(viewer, serverVisibility(name, mcpConfigs[name]));
    const toolAllowed = (tool: string) =>
      Object.keys(mcpConfigs).some((server) => toolBelongsTo(tool, [server]) && serverAllowed(server));

    // Optional moderation of the newest message (MODERATION=public|on).
    const newest = messages?.[messages.length - 1];
    if (newest?.role === "user" && typeof newest.content === "string" && shouldModerate(viewer)) {
      const verdict = await withSpan("moderation.input", { "moderation.model": MODERATION_MODEL }, async (span) => {
        const r = await moderateInput(newest.content);
        span.set({ "moderation.flagged": r.flagged, "moderation.categories": r.categories.join(","), "moderation.ms": r.ms, ...(r.error && { "moderation.error": r.error }) });
        return r;
      });
      if (verdict.error) logger.warn(`Chat /moderation: check failed after ${verdict.ms}ms (${verdict.error}), message let through`);
      if (verdict.flagged) {
        logger.log(`Chat /moderation: blocked viewer=${viewer} ${describeCategories(verdict.categories)} in ${verdict.ms}ms`);
        return new Response(replyFor(verdict.categories), {
          headers: { "Content-Type": "text/plain; charset=utf-8", "X-Model": "moderation", "X-Moderation": verdict.categories.join(",") },
        });
      }
    }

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
    // Retrieved chunks, kept with their ids so answers can cite them later.
    const chunks: PromptChunk[] = [];
    // Chunk id -> where it came from, for the source chips in the UI.
    const sources = new Map<string, { source: string; section: string }>();
    let detectedMode: ContextMode = mode || "default";
    // MCP servers this question needs. Empty: the fixed workflow answers
    // (retrieve, then one generation call). Otherwise the agent runs with
    // only these servers' tools.
    let agentServers: string[] = [];
    // For the quality metrics: how much retrieval found and kept.
    const retrievalInfo = { found: 0, kept: 0, topScore: null as number | null };
    // Set when this question may be cached: stored after a grounded answer.
    let cacheCtx: { question: string; scope: CacheScope; embedding: number[] | null } | null = null;

    if (messages.length > 0) {
      const lastMessage = messages[messages.length - 1];
      if (lastMessage.role === "user") {
        logger.log(`Chat /input: "${lastMessage.content}"`);
        // A follow-up ("and before that?") is rewritten into a standalone
        // question for routing and search; the model still answers the
        // user's own words.
        rootSpan.set({ "input.value": lastMessage.content, "chat.turns": messages.length });
        const searchQuery = await withSpan("chat.rewrite", { "openinference.span.kind": "CHAIN" }, async (s) => {
          const q = await rewriteStandalone(messages, req.signal);
          s.set({ "input.value": lastMessage.content, "output.value": q, "rewrite.changed": q !== lastMessage.content });
          return q;
        });
        if (searchQuery !== lastMessage.content) logger.log(`Chat /rewrite: "${searchQuery}"`);
        // Auto-detect intent if no explicit mode was provided
        if (!mode) {
          detectedMode = await withSpan("router.intent", {}, async (s) => {
            const m = await router.detectIntent(searchQuery);
            s.set({ "router.mode": m });
            return m;
          });
        }

        // Dynamically detect relevant MCP servers based on query keywords to prevent starting unused processes
        let relevantServers: string[] | undefined = undefined;
        try {
          {
            // Servers with private data (Strava, presence, notes) only run for the owner.
            relevantServers = gateServers(Object.keys(mcpConfigs).filter(serverAllowed), searchQuery);
            agentServers = relevantServers;
            logger.log(`Chat /path: ${agentServers.length ? `agent [${agentServers.join(", ")}]` : "workflow"}`);
          }
        } catch (e) {
          console.error("Failed to read MCP servers to filter relevant ones", e);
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
          const memoryType = await withSpan("router.memory", {}, async (s) => {
            const t = await router.route(searchQuery);
            s.set({ "router.memory_type": String(t), "router.agent_servers": agentServers.join(",") || "none" });
            return t;
          });
          const targetCategory = getCategoryForMemoryType(memoryType);

          // Answer cache: only self-contained static questions (memory/answer_cache.ts).
          const skip = cacheMode() === "off" ? "off" : skipReason({ turns: messages.length, category: targetCategory, agentServers, question: searchQuery });
          if (skip) {
            logger.log(`Cache /skip: ${skip}`);
          } else {
            const iv = await indexVersion().catch(() => null);
            if (iv) {
              const scope: CacheScope = { mode: detectedMode, viewer, promptVersion: PROMPT_VERSION, indexVersion: iv };
              // The exact check needs no embedding. The embedding (for a
              // semantic check, or to store the answer) goes through
              // embedQuery's cache, which retrieval then reuses.
              let embedding: number[] | null = null;
              const hit = await withSpan("cache.lookup", { "cache.mode": cacheMode() }, async (span) => {
                let h = await lookupExact(searchQuery, scope);
                if (!h) {
                  embedding = await embedQuery(searchQuery).catch(() => null);
                  if (embedding && cacheMode() === "semantic") h = await lookupSimilar(embedding, scope);
                }
                span.set({ "cache.hit": h?.kind ?? "miss", ...(h && { "cache.similarity": +h.similarity.toFixed(4), "cache.question": h.question }) });
                return h;
              });
              if (hit) {
                logger.log(`Cache /hit: ${hit.kind} ${hit.similarity.toFixed(3)} "${hit.question}" in ${timer.elapsed()}ms`);
                const traceId = rootSpan.traceId || newAnswerId();
                rememberAnswer(traceId, { question: lastMessage.content, answer: hit.answer, model: hit.model });
                recordAnswer({
                  traceId, latencyMs: timer.elapsed(), model: hit.model, path: "cache", mode: detectedMode,
                  inputTokens: stats.inputTokens, outputTokens: stats.outputTokens, llmCalls: stats.llmCalls,
                  grounding: "SAFE", retrievalFound: 0, retrievalKept: 0, topScore: null,
                  question: lastMessage.content, answer: hit.answer, context: "",
                });
                rootSpan.set({ "output.value": hit.answer, "chat.path": "cache", "chat.model": hit.model });
                const res = new Response(hit.answer, {
                  headers: {
                    "Content-Type": "text/plain; charset=utf-8",
                    "X-Model": hit.model,
                    "X-Cache": `${hit.kind};similarity=${hit.similarity.toFixed(3)}`,
                    "X-Trace-Id": traceId,
                    "X-Sources": encodeURIComponent(JSON.stringify(hit.sources ?? [])),
                  },
                });
                if (isRateLimitEnabled && !isAuthenticated) {
                  res.headers.set("Set-Cookie", `free_chat_count=${chatCount + 1}; Path=/; Max-Age=86400; HttpOnly; SameSite=Strict`);
                }
                return res;
              }
              cacheCtx = { question: searchQuery, scope, embedding };
            }
          }

          let dbSearchPromise = Promise.resolve<{ doc: { id?: string; content: string; metadata?: Record<string, unknown> }; score: number }[]>([]);
          let mcpSearchPromise = Promise.resolve("");

          const queryLower = searchQuery.toLowerCase();

          // Skip database vector search for small talk or pure realtime presence requests to make it faster
          const isConversational = targetCategory === "conversational";
          const isPurePresence = targetCategory === "dynamic" && (
            queryLower.includes("doing") || 
            queryLower.includes("active app") || 
            queryLower.includes("presence") || 
            queryLower.includes("workstation")
          );

          // A dated activity question ("on 15 August 2026", "in January 2026")
          // searches only that window; the embedding alone can't match dates.
          const range = targetCategory === "dynamic" ? router.dateRange(searchQuery) : null;
          if (range) logger.log(`Router /date: ${range.label}`);

          if (!isConversational && !isPurePresence) {
            dbSearchPromise = withSpan("retrieval", { "retrieval.category": targetCategory, "retrieval.k": 10, "openinference.span.kind": "RETRIEVER", "input.value": searchQuery }, () => vectorStore
              .search(searchQuery, 10, {
                category: targetCategory,
                viewer,
                ...(range && { occurredAfter: range.after, occurredBefore: range.before }),
              })
              .then((r) =>
                // Nothing on that day: fall back to the undated search, so the
                // model can still say what's nearby instead of seeing nothing.
                r.length === 0 && range
                  ? vectorStore.search(searchQuery, 10, { category: targetCategory, viewer })
                  : r,
              ));
          }

          if (targetCategory === "dynamic") {
            const dynamicMcpTasks: Promise<string>[] = [];
            const registeredTools = registry.listTools().filter((t) => toolAllowed(t.name));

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

            if (stravaTool && router.isToolRelevant(stravaTool.name, searchQuery)) {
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
            if (githubTool && router.isToolRelevant(githubTool.name, searchQuery)) {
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
            if (presenceTool && router.isToolRelevant(presenceTool.name, searchQuery)) {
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
            results = await vectorStore.search(searchQuery, 10, {
              category: "static",
              viewer,
            });
          }

          if (results.length > 0 || mcpContent) {
            // Results are ranked best-first; the route's budget keeps the best
            // that fit and skips chunks too big for what's left.
            const budget = contextBudget(targetCategory);
            const fill = fillBudget(results, (r) => countTokens(r.doc.content), budget);
            const kept: PromptChunk[] = [];
            const used = fill.used;
            for (const r of fill.kept) {
              // Short ids ("c1") are cheap to cite and easy to check; the
              // database id would cost tokens and invite copying mistakes.
              const meta = r.doc.metadata ?? {};
              kept.push({
                id: `c${kept.length + 1}`,
                source: String(meta.source ?? "unknown"),
                content: r.doc.content,
              });
              sources.set(`c${kept.length}`, {
                source: String(meta.source ?? "unknown"),
                section: String(meta.title ?? meta.itemKey ?? r.doc.content.split("\n")[0]).slice(0, 80),
              });
            }
            if (kept.length < results.length) {
              logger.log(
                `Chat /context_budget: kept ${kept.length}/${results.length} chunks (${used} tokens, budget ${budget}, route ${targetCategory})`,
              );
            }
            chunks.push(...kept);
            Object.assign(retrievalInfo, { found: results.length, kept: kept.length, topScore: results[0]?.score ?? null });
            rootSpan.set({
              "retrieval.category": targetCategory,
              "retrieval.found": results.length,
              "retrieval.kept": kept.length,
              "retrieval.budget": budget,
              "retrieval.context_tokens": used,
              "retrieval.kept_ids": fill.kept.map((r) => r.doc.id ?? "?").join(","),
              "retrieval.kept_scores": fill.kept.map((r) => r.score.toFixed(3)).join(","),
            });
            if (mcpContent) {
              chunks.push({ id: "live", source: "live-tools", content: mcpContent });
              sources.set("live", { source: "live-tools", section: "Live data from connected apps" });
            }
            contextString = formatContext(chunks);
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
    // Extract user/assistant messages (exclude any prior system messages)
    const fullConversation: ChatTurn[] = messages.map(
      (m: { role: string; content: string }) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }),
    );
    // Long histories: older turns become one summary turn, the recent ones stay as they are.
    const compacted = await timer.time("summarise", () =>
      compactHistory(fullConversation, async (older) => {
        const res = await getLLMProvider().chat(
          [
            { role: "system", content: SUMMARY_SYSTEM },
            { role: "user", content: transcript(older) },
          ],
          { temperature: 0 },
        );
        return res.content;
      }).catch((err) => {
        logger.log(`Chat /history: summary failed, sending full history (${describeError(err)})`);
        return { turns: fullConversation, summarised: 0 };
      }),
    );
    if (compacted.summarised) logger.log(`Chat /history: summarised ${compacted.summarised} older turns`);
    const baseConversation: ChatTurn[] = compacted.turns;
    // One builder for every request: static system prompt with <profile>,
    // earlier turns unchanged, then <context> and <question> on the last turn.
    // Multi-step questions (dates, totals, comparisons) get a <thinking> step;
    // everything else skips it, since it costs tokens and latency.
    const reasoningNote = needsReasoning(messages[messages.length - 1]?.content ?? "") ? REASONING_NOTE : undefined;
    const withReasoning = (note?: string) =>
      [reasoningNote, note].filter(Boolean).join("\n\n") || undefined;
    const turnMessages = (note?: string) =>
      buildPrompt({ mode: detectedMode, chunks, conversation: baseConversation, note: withReasoning(note) }).messages;
    const prompt = buildPrompt({ mode: detectedMode, chunks, conversation: baseConversation, note: reasoningNote });
    // Every model reply passes through here, so reasoning never reaches the
    // grounding check, the logs or the user.
    let answeredBy: ModelUsed | undefined;
    const generate = <T,>(fn: () => Promise<T>): Promise<T> =>
      timer.time("generate", async () => {
        const { result, used } = await trackModelUsed(fn);
        if (used) answeredBy = used;
        return result;
      }).then((r) =>
        typeof r === "string"
          ? (stripThinking(r) as T)
          : r && typeof r === "object" && "content" in r && typeof r.content === "string"
            ? { ...r, content: stripThinking(r.content) }
            : r,
      );
    const systemPrompt = prompt.system;
    const conversationMessages = prompt.messages;

    logger.log(
      `Chat /prompt_tokens: system=${countTokens(systemPrompt)} context=${countTokens(contextString)} ` +
        `conversation=${countTokens(baseConversation.map((m) => m.content).join("\n"))}`,
    );

    timer.mark("retrieval");
    signal.throwIfAborted();

    // Servers were chosen from the rewritten question above; connect any
    // that aren't up yet.
    if (agentServers.length > 0) {
      try {
        await initializeMcpTools(agentServers);
      } catch (mcpErr) {
        console.error("Failed to initialize MCP tools during chat:", mcpErr);
      }
    }

    timer.mark("mcp_init");

    // Use agent loop with tool calling
    const selectedProvider = provider || process.env.LLM_PROVIDER || "groq";
    const isGroqProvider = selectedProvider.toLowerCase() === "groq";

    let finalResponseText = "";
    // Live tool results the agent saw, kept for the nightly judge's evidence.
    let liveToolOutputs: string[] = [];
    let ranAgent = false;

    const lastUserMessage =
      messages.length > 0 ? messages[messages.length - 1].content : "";

    const onlyGated = (name: string) => toolBelongsTo(name, agentServers);

    if (isGroqProvider && agentServers.length > 0) {
      try {
        const toolOutputs: string[] = [];
        liveToolOutputs = toolOutputs;
        let agentResponse = await generate(() =>
          runAgentLoop(systemPrompt, conversationMessages, toolOutputs, signal, onlyGated),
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
            const correctiveMessages = turnMessages(groundingWarning(grounding.feedback));
            const correctiveToolOutputs: string[] = [];
            agentResponse = await generate(() =>
              runAgentLoop(systemPrompt, correctiveMessages, correctiveToolOutputs, signal, onlyGated),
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
    } else if (!isGroqProvider && agentServers.length > 0) {
      // For non-Groq providers, run the JSON-based agent loop if tools are registered
      const registeredTools = registry.listTools();
      if (registeredTools.length > 0) {
        try {
          const llmProvider = getLLMProvider(selectedProvider);
          const toolOutputs: string[] = [];
          liveToolOutputs = toolOutputs;
          let agentResponse = await generate(() =>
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
              const correctiveMessages = turnMessages(groundingWarning(grounding.feedback));
              const correctiveToolOutputs: string[] = [];
              agentResponse = await generate(() =>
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
        const res = await generate(() =>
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
              ...turnMessages(groundingWarning(grounding.feedback)),
            ];
            const correctedRes = await generate(() =>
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

    // Drop citations to chunks that were never in the context, and log
    // factual sentences that cite nothing.
    const citations = checkCitations(finalResponseText, sources.keys());
    finalResponseText = citations.text;
    if (citations.invalid.length) logger.log(`Chat /citations: removed invented ${citations.invalid.join(", ")}`);
    if (citations.uncited.length) logger.log(`Chat /citations: ${citations.uncited.length} sentence(s) without a citation`);
    const citedSources = citations.cited.map((id) => ({ id, ...sources.get(id)! }));

    // Last check before anyone sees it: no secrets for anyone, and no contact
    // details or blocklisted private facts for anyone but the owner.
    const filtered = withSpan("output.filter", { "chat.viewer": viewer }, async (span) => {
      const r = filterOutput(finalResponseText, viewer);
      span.set({ "filter.hits": JSON.stringify(r.hits) });
      return r;
    });
    const { text: safeText, hits: filterHits } = await filtered;
    if (Object.keys(filterHits).length) {
      logger.log(`Chat /output_filter: viewer=${viewer} removed ${Object.entries(filterHits).map(([k, n]) => `${k}×${n}`).join(", ")}`);
      finalResponseText = safeText;
    }

    logger.log(
      `Chat /output: "${finalResponseText.substring(0, 100).replace(/\n/g, " ")}${finalResponseText.length > 100 ? "..." : ""}"`,
    );

    // The answer is buffered until the grounding check passes, so the first
    // byte reaches the client only now: time-to-first-token equals the total.
    const modelUsed = describeModelUsed(answeredBy);
    rootSpan.set({
      "output.value": finalResponseText,
      "chat.mode": detectedMode,
      "chat.path": agentServers.length ? "agent" : "workflow",
      "chat.model": modelUsed,
      "prompt.version": prompt.version,
    });
    logger.log(`Chat /timing: model=${modelUsed} ${timer.summary()} prompt=${prompt.version}`);

    // Feedback names this id; the server keeps the question and answer for it.
    const traceId = rootSpan.traceId || newAnswerId();
    rememberAnswer(traceId, { question: lastUserMessage, answer: finalResponseText, model: modelUsed });
    recordAnswer({
      traceId,
      latencyMs: timer.elapsed(),
      model: modelUsed,
      path: agentServers.length ? "agent" : "workflow",
      mode: detectedMode,
      inputTokens: stats.inputTokens,
      outputTokens: stats.outputTokens,
      llmCalls: stats.llmCalls,
      grounding: stats.grounding[0] ?? "NONE",
      retrievalFound: retrievalInfo.found,
      retrievalKept: retrievalInfo.kept,
      topScore: retrievalInfo.topScore,
      question: lastUserMessage,
      answer: finalResponseText,
      context: liveToolOutputs.length ? `${contextString}\n\nReal-time Tool Outputs:\n${liveToolOutputs.join("\n")}` : contextString,
    });

    // Only answers that passed the grounding check are reused.
    if (cacheCtx && stats.grounding[stats.grounding.length - 1] === "SAFE" && !isIdk(finalResponseText)) {
      void store(cacheCtx.question, cacheCtx.embedding, cacheCtx.scope, { answer: finalResponseText, sources: citedSources, model: modelUsed });
    }

    // Proposes facts for review; runs after the reply and never delays it.
    if (process.env.FACT_EXTRACTION !== "off") void proposeFactsFrom(fullConversation);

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
        "X-Model": modelUsed,
        "X-Trace-Id": traceId,
        // Headers must be ASCII, so the JSON is URI-encoded.
        "X-Sources": encodeURIComponent(JSON.stringify(citedSources)),
        "X-Citations": JSON.stringify({ validRate: citations.validRate, invalid: citations.invalid.length, uncited: citations.uncited.length }),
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
      rootSpan.fail("client disconnected");
      logger.log(`Chat /aborted: client disconnected after ${timer.elapsed()}ms (${timer.summary()})`);
      // 499 = client closed request; nobody reads this response.
      return new Response(null, { status: 499 });
    }
    rootSpan.fail(error instanceof Error ? error.message : String(error));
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
