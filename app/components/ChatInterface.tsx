"use client";

import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import { AnswerFeedback } from "./AnswerFeedback";
import { AnswerText } from "./AnswerText";
import {
  ScrollArea,
  TextField,
  IconButton,
  Box,
  Flex,
  Text,
  Card,
  Avatar,
  Select,
  Badge,
  Button,
} from "@radix-ui/themes";
import { PaperPlaneIcon, StopIcon } from "@radix-ui/react-icons";
import { Mode } from "./ContextSelector";
import { useModes } from "./useModes";
import { stripCitations } from "@/model/middleware/citations";
import { EVENT_STREAM_TYPE, readEvents, type ChatSource } from "@/utils/chat_events";
import { viewerHeaders } from "./admin_fetch";
import { sourceLabel } from "./source_label";
import { SpeakButton, VoiceInput } from "./VoiceInput";

type Message = {
  role: "user" | "assistant" | "system";
  content: string;
  /** Shown in the UI but never sent to the model (greeting, errors, "Stopped"). */
  uiOnly?: boolean;
  /** Chunks the answer cited, shown as chips under it. */
  sources?: ChatSource[];
  /** The answer's trace id, for 👍/👎 feedback. */
  traceId?: string;
  /** The twin didn't have the answer: offer questions it can answer. */
  idk?: boolean;
  /** The question was asked by voice: read the answer aloud. */
  spoken?: boolean;
};

/** Example questions as buttons; a click asks the question. */
function Starters({ questions, onPick }: { questions: string[]; onPick: (question: string) => void }) {
  return (
    <Flex gap="2" wrap="wrap">
      {questions.map((q) => (
        <Button key={q} size="1" variant="soft" radius="full" type="button" onClick={() => onPick(q)}>
          {q}
        </Button>
      ))}
    </Flex>
  );
}

interface ChatInterfaceProps {
  mode: Mode;
  setMode: (mode: Mode) => void;
}

export function ChatInterface({ mode, setMode }: ChatInterfaceProps) {
  const { modes: modeOptions, owner } = useModes();
  const starters = (modeOptions.find((m) => m.id === mode) ?? modeOptions[0]).starters;
  const initials = owner.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "AI";
  const [messages, setMessages] = useState<Message[]>([]);
  // What the server is doing right now, e.g. "Checking GitHub…".
  const [step, setStep] = useState("");
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  // One controller per request; Stop aborts it, which also cancels the server's work.
  const abortRef = useRef<AbortController | null>(null);
  // Groups this page's chat turns into one session in the traces.
  const [sessionId] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now()),
  );
  const [availableModels, setAvailableModels] = useState<
    { id: string; name: string }[]
  >([]);
  const [selectedModel, setSelectedModel] = useState<string>("groq");
  const viewportRef = useRef<HTMLDivElement>(null);

  // Limits are enforced by the server (per address, see utils/rate_limit.ts);
  // the chat only reports them.
  // true on the client, false during SSR — without a setState in an effect.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  useEffect(() => {
    async function fetchModels() {
      try {
        const res = await fetch("/api/models");
        const data = await res.json();
        setAvailableModels(data.models || []);
        if (data.models?.length > 0) {
          setSelectedModel(data.models[0].id);
        }
      } catch (err) {
        console.error("Failed to fetch available models", err);
      }
    }
    fetchModels();
  }, []);

  useEffect(() => {
    if (viewportRef.current) {
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
    }
  }, [messages, isLoading]);

  const ask = async (question: string, spoken = false) => {
    if (!question.trim() || isLoading) return;

    const userMessage: Message = { role: "user", content: question };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setStep("");
    setIsLoading(true);

    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = performance.now();
    let firstStepAt: number | null = null;
    // Shown in the chat but never sent to the model.
    const addNotice = (content: string) =>
      setMessages((prev) => [...prev, { role: "assistant", content, uiOnly: true }]);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: EVENT_STREAM_TYPE,
        ...viewerHeaders(),
      };

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { ...headers, "x-session-id": sessionId },
        signal: controller.signal,
        body: JSON.stringify({
          // The model has no memory between requests: the whole conversation is
          // re-sent each turn. UI-only lines are left out so the model never
          // sees "Connection interrupted" as something it said.
          messages: [...messages, userMessage]
            .filter((m) => !m.uiOnly)
            .map(({ role, content }) => ({ role, content })),
          mode,
          provider: selectedModel,
        }),
      });

      if (response.status === 429) {
        const { error } = await response.json().catch(() => ({ error: "" }));
        const wait = Number(response.headers.get("Retry-After"));
        const when = !wait ? "a little later" : wait < 90 ? `in about ${Math.ceil(wait)} seconds` : wait < 5400 ? `in about ${Math.ceil(wait / 60)} minutes` : `in about ${Math.round(wait / 3600)} hours`;
        addNotice(`⚠️ ${error || "You've sent a lot of messages."} Please try again ${when}.`);
        return;
      }

      if (response.status === 413) {
        const { error } = await response.json().catch(() => ({ error: "That message is too long." }));
        addNotice(`⚠️ ${error}`);
        return;
      }

      if (!response.ok || !response.body) throw new Error("Failed to fetch");

      // Replies settled before any work started (moderation) come as plain text.
      if (!response.headers.get("content-type")?.includes(EVENT_STREAM_TYPE)) {
        addNotice(await response.text());
        return;
      }

      let finished = false;
      await readEvents(response.body, (event) => {
        if (event.type === "status") {
          firstStepAt ??= performance.now();
          setStep(event.text);
        } else if (event.type === "answer") {
          finished = true;
          setMessages((prev) => [
            ...prev,
            {
              role: "assistant",
              // The [c1] markers become chips; stripping them also keeps old
              // chunk ids out of the history sent with the next question.
              content: stripCitations(event.text),
              sources: event.sources,
              traceId: event.traceId,
              idk: event.idk,
              spoken,
            },
          ]);
        } else {
          finished = true;
          addNotice(`⚠️ ${event.error}`);
        }
      });
      if (!finished) throw new Error("The reply ended early");

      console.info(
        `[chat] first step ${Math.round((firstStepAt ?? performance.now()) - startedAt)}ms, total ${Math.round(performance.now() - startedAt)}ms`,
      );
    } catch (error) {
      if (controller.signal.aborted) {
        addNotice("⏹ Stopped.");
        console.info(`[chat] stopped after ${Math.round(performance.now() - startedAt)}ms`);
        return;
      }
      console.error("Chat error:", error);
      addNotice("⚠️ Connection interrupted.");
    } finally {
      abortRef.current = null;
      setIsLoading(false);
    }
  };

  const handleStop = () => abortRef.current?.abort();

  if (!mounted) {
    return (
      <Card
        size="3"
        variant="surface"
        style={{ height: "100%", display: "flex", flexDirection: "column" }}
      >
        <Flex align="center" justify="center" style={{ height: "100%" }}>
          <Text size="3" color="gray" className="spin">
            ⏳
          </Text>
        </Flex>
      </Card>
    );
  }

  return (
    <Card
      size="3"
      variant="surface"
      style={{ height: "100%", display: "flex", flexDirection: "column" }}
    >
      <Flex direction="column" height="100%">
        {/* Messages Auto-scroll Area */}
        <ScrollArea
          type="auto"
          scrollbars="vertical"
          style={{ flexGrow: 1, paddingRight: "16px", marginBottom: "16px" }}
        >
          <div
            ref={viewportRef}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "16px",
              paddingBottom: "16px",
            }}
          >
            <Flex justify="start">
              <Avatar fallback={initials} size="2" color="indigo" radius="full" mr="2" />
              <Box style={{ maxWidth: "85%", backgroundColor: "var(--gray-3)", borderRadius: "12px", borderTopLeftRadius: "2px", padding: "12px 16px" }}>
                <Text size="2" as="p" style={{ lineHeight: "1.5" }}>
                  Hi! I&apos;m {owner ? `${owner}'s` : "an"} AI twin. Ask me about work, projects or life outside work.
                </Text>
                <Text size="1" color="gray" as="p" mt="1">
                  You&apos;re talking to an AI, not {owner || "a person"}. It can be wrong, so check anything important.
                </Text>
              </Box>
            </Flex>
            {messages.length === 0 && <Starters questions={starters} onPick={(q) => void ask(q)} />}

            {messages.map((msg, index) => (
              <Flex key={index} justify={msg.role === "user" ? "end" : "start"}>
                {msg.role === "assistant" && (
                  <Avatar
                    fallback={initials}
                    size="2"
                    color="indigo"
                    radius="full"
                    mr="2"
                  />
                )}
                <Box
                  style={{
                    maxWidth: "85%",
                    backgroundColor:
                      msg.role === "user" ? "var(--indigo-9)" : "var(--gray-3)",
                    color: msg.role === "user" ? "white" : "var(--gray-12)",
                    borderRadius: "12px",
                    borderTopRightRadius: msg.role === "user" ? "2px" : "12px",
                    borderTopLeftRadius:
                      msg.role === "assistant" ? "2px" : "12px",
                    padding: "12px 16px",
                  }}
                >
                  <Text
                    as="div"
                    size="2"
                    style={{
                      whiteSpace: msg.role === "assistant" ? undefined : "pre-wrap",
                      lineHeight: "1.5",
                    }}
                  >
                    {msg.role === "assistant" ? <AnswerText text={msg.content} /> : msg.content}
                  </Text>
                  {msg.sources && msg.sources.length > 0 && (
                    <Flex gap="1" wrap="wrap" mt="2" align="center">
                      <Text size="1" color="gray">
                        From:
                      </Text>
                      {msg.sources.map((src) => (
                        <Badge key={src.id} color="gray" variant="surface" radius="full" title={src.section}>
                          {sourceLabel(src.source)}: {src.section.length > 32 ? `${src.section.slice(0, 32)}…` : src.section}
                        </Badge>
                      ))}
                    </Flex>
                  )}
                  {msg.idk && index === messages.length - 1 && !isLoading && (
                    <Box mt="2">
                      <Text size="1" color="gray" as="p" mb="1">
                        Here&apos;s what I can help with:
                      </Text>
                      <Starters questions={starters.filter((q) => !messages.some((m) => m.content === q))} onPick={(q) => void ask(q)} />
                    </Box>
                  )}
                  {msg.role === "assistant" && msg.traceId && !msg.uiOnly && (
                    <Flex align="center" gap="3">
                      <AnswerFeedback key={msg.traceId} traceId={msg.traceId} />
                      <SpeakButton text={msg.content} auto={msg.spoken} />
                    </Flex>
                  )}
                </Box>
              </Flex>
            ))}

            {isLoading && (
              <Flex justify="start">
                <Avatar
                  fallback={initials}
                  size="2"
                  color="indigo"
                  radius="full"
                  mr="2"
                />
                <Box
                  style={{
                    backgroundColor: "var(--gray-3)",
                    borderRadius: "12px",
                    borderTopLeftRadius: "2px",
                    padding: "12px 16px",
                  }}
                >
                  <Text size="2" color="gray" className="animate-pulse" role="status" aria-live="polite">
                    {step || "Thinking…"}
                  </Text>
                </Box>
              </Flex>
            )}
          </div>
        </ScrollArea>

        {/* Input Form */}
        {
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void ask(input);
            }}
            style={{ marginTop: "auto" }}>
            <TextField.Root
              size="3"
              placeholder="Send a message..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isLoading}
            >
              <TextField.Slot pr="1" side="right">
                <VoiceInput
                  disabled={isLoading}
                  onText={(text) => void ask(text, true)}
                  onError={(message) => setMessages((prev) => [...prev, { role: "assistant", content: `⚠️ ${message}`, uiOnly: true }])}
                />
                {isLoading ? (
                  <IconButton
                    size="2"
                    variant="solid"
                    color="red"
                    type="button"
                    onClick={handleStop}
                    aria-label="Stop generating"
                  >
                    <StopIcon />
                  </IconButton>
                ) : (
                  <IconButton
                    size="2"
                    variant="solid"
                    color="indigo"
                    type="submit"
                    disabled={!input.trim()}
                    aria-label="Send message"
                  >
                    <PaperPlaneIcon />
                  </IconButton>
                )}
              </TextField.Slot>
            </TextField.Root>
            <Flex
              direction={{ initial: "column", md: "row" }}
              justify="between"
              align={{ initial: "start", md: "center" }}
              mt="2"
              gap="2"
            >
              <Flex align="center" gap="4" wrap="wrap">
                <Flex align="center" gap="2">
                  <Text size="1" color="gray">
                    Context Mode:
                  </Text>
                  <Select.Root
                    size="1"
                    value={mode}
                    onValueChange={(val) => setMode(val as Mode)}
                  >
                    <Select.Trigger variant="ghost" />
                    <Select.Content>
                      {modeOptions.map((m) => (
                        <Select.Item key={m.id} value={m.id}>
                          {m.label}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </Flex>

              </Flex>
              {availableModels.length > 0 && (
                <Flex align="center" gap="2">
                  <Text size="1" color="gray">
                    LLM Provider:
                  </Text>
                  <Select.Root
                    size="1"
                    value={selectedModel}
                    onValueChange={setSelectedModel}
                  >
                    <Select.Trigger variant="ghost" />
                    <Select.Content>
                      {availableModels.map((m) => (
                        <Select.Item key={m.id} value={m.id}>
                          {m.name}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </Flex>
              )}
            </Flex>
          </form>
        }

      </Flex>
    </Card>
  );
}
