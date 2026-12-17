"use client";

import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import { AnswerFeedback } from "./AnswerFeedback";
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
} from "@radix-ui/themes";
import { PaperPlaneIcon, StopIcon } from "@radix-ui/react-icons";
import { Mode } from "./ContextSelector";
import { useModes } from "./useModes";
import { stripCitations } from "@/model/middleware/citations";
import { viewerHeaders } from "./admin_fetch";

type Message = {
  role: "user" | "assistant" | "system";
  content: string;
  /** Shown in the UI but never sent to the model (greeting, errors, "Stopped"). */
  uiOnly?: boolean;
  /** Chunks the answer cited, shown as chips under it. */
  sources?: Source[];
  /** The answer's trace id, for 👍/👎 feedback. */
  traceId?: string;
};

type Source = { id: string; source: string; section: string };

function parseSources(header: string | null): Source[] {
  if (!header) return [];
  try {
    return JSON.parse(decodeURIComponent(header)) as Source[];
  } catch {
    return [];
  }
}

// Marks an answer cut short by Stop; stripped before history goes to the model.
const STOPPED_SUFFIX = " …(stopped)";

interface ChatInterfaceProps {
  mode: Mode;
  setMode: (mode: Mode) => void;
}

const readLocal = (key: string) =>
  typeof window === "undefined" ? "" : localStorage.getItem(key) || "";

export function ChatInterface({ mode, setMode }: ChatInterfaceProps) {
  const { modes: modeOptions, owner: ownerName } = useModes();
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content:
        "Hello! I'm a digital twin 🚀\nI can tell you about my work and life, or we can just chat. What would you like to know?",
      uiOnly: true,
    },
  ]);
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

  // Free Tier Rate Limiting & Developer Authentication
  // Read once on the client. The component renders a placeholder until
  // mounted, so these differing from the server's defaults can't cause a
  // hydration mismatch.
  const [passcode, setPasscode] = useState(() => readLocal("dev_passcode"));
  const [customKey, setCustomKey] = useState(() => readLocal("custom_api_key"));
  const [isAuthenticated, setIsAuthenticated] = useState(
    () => readLocal("dev_passcode") === "developer" || readLocal("custom_api_key").trim().length > 0,
  );
  const [freeMessagesCount, setFreeMessagesCount] = useState(() => {
    if (typeof document === "undefined") return 0;
    const count = document.cookie
      .split("; ")
      .find((row) => row.startsWith("free_chat_count="))
      ?.split("=")[1];
    return count ? parseInt(count, 10) || 0 : 0;
  });
  const [showAuthForm, setShowAuthForm] = useState(false);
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

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!input.trim() || isLoading) return;

    // Enforce front-end limit check
    if (!isAuthenticated && freeMessagesCount >= 5) {
      return;
    }

    const userMessage: Message = { role: "user", content: input };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);

    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = performance.now();
    let firstByteAt: number | null = null;
    let assistantMessage = "";
    let placeholderAdded = false;

    // Replaces the last message without mutating the previous state object.
    const setLastAssistant = (content: string, uiOnly = false, sources?: Source[], traceId?: string) =>
      setMessages((prev) => [
        ...prev.slice(0, -1),
        { role: "assistant", content, uiOnly, sources, traceId },
      ]);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...viewerHeaders(),
      };
      if (passcode) {
        headers["x-auth-passcode"] = passcode;
      }
      if (customKey) {
        headers["x-custom-api-key"] = customKey;
      }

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
            .map(({ role, content }) => ({
              role,
              content: content.replace(STOPPED_SUFFIX, ""),
            })),
          mode,
          provider: selectedModel,
        }),
      });

      if (response.status === 429) {
        setFreeMessagesCount(5);
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content:
              "⚠️ Free tier limit reached. Please authenticate in the panel below to unlock unlimited conversations.",
            uiOnly: true,
          },
        ]);
        return;
      }

      if (response.status === 413) {
        const { error } = await response.json().catch(() => ({ error: "That message is too long." }));
        setMessages((prev) => [...prev, { role: "assistant", content: `⚠️ ${error}`, uiOnly: true }]);
        return;
      }

      if (!response.ok) throw new Error("Failed to fetch");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("No reader");

      const decoder = new TextDecoder();
      setMessages((prev) => [...prev, { role: "assistant", content: "" }]);
      placeholderAdded = true;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        firstByteAt ??= performance.now();

        // stream: true keeps a multi-byte character (emoji, ₹, Hindi) that is
        // split across two chunks in the decoder until its last byte arrives,
        // instead of emitting "\uFFFD" garbage.
        assistantMessage += decoder.decode(value, { stream: true });
        setLastAssistant(assistantMessage);
      }
      assistantMessage += decoder.decode(); // flush any buffered bytes
      // The [c1] markers become chips; stripping them also keeps old chunk
      // ids out of the history sent with the next question.
      setLastAssistant(
        stripCitations(assistantMessage),
        false,
        parseSources(response.headers.get("x-sources")),
        response.headers.get("x-trace-id") || undefined,
      );

      const total = performance.now() - startedAt;
      console.info(
        `[chat] first byte ${Math.round((firstByteAt ?? performance.now()) - startedAt)}ms, total ${Math.round(total)}ms`,
      );

      if (!isAuthenticated) {
        setFreeMessagesCount((prev) => Math.min(5, prev + 1));
      }
    } catch (error) {
      if (controller.signal.aborted) {
        // Keep whatever already arrived; mark the message as cut short.
        const stopped = assistantMessage
          ? `${assistantMessage}${STOPPED_SUFFIX}`
          : "⏹ Stopped.";
        if (placeholderAdded) setLastAssistant(stopped, !assistantMessage);
        else setMessages((prev) => [...prev, { role: "assistant", content: stopped, uiOnly: true }]);
        console.info(`[chat] stopped after ${Math.round(performance.now() - startedAt)}ms`);
        return;
      }
      console.error("Chat error:", error);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "⚠️ Connection interrupted.", uiOnly: true },
      ]);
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
            {messages.map((msg, index) => (
              <Flex key={index} justify={msg.role === "user" ? "end" : "start"}>
                {msg.role === "assistant" && (
                  <Avatar
                    fallback="RP"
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
                    size="2"
                    style={{ whiteSpace: "pre-wrap", lineHeight: "1.5" }}
                  >
                    {msg.content}
                  </Text>
                  {msg.sources && msg.sources.length > 0 && (
                    <Flex gap="1" wrap="wrap" mt="2">
                      {msg.sources.map((src) => (
                        <Badge key={src.id} color="gray" variant="surface" radius="full" title={src.section}>
                          {src.source}: {src.section.length > 32 ? `${src.section.slice(0, 32)}…` : src.section}
                        </Badge>
                      ))}
                    </Flex>
                  )}
                  {msg.role === "assistant" && msg.traceId && !msg.uiOnly && (
                    <AnswerFeedback key={msg.traceId} traceId={msg.traceId} />
                  )}
                </Box>
              </Flex>
            ))}

            {isLoading && (
              <Flex justify="start">
                <Avatar
                  fallback="RP"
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
                  <Text size="2" color="gray" className="animate-pulse">
                    Thinking...
                  </Text>
                </Box>
              </Flex>
            )}
          </div>
        </ScrollArea>

        {/* Input Form & Locked Overlay */}
        {!isAuthenticated && freeMessagesCount >= 5 ? (
          <Box
            style={{
              marginTop: "auto",
              padding: "20px",
              border: "1px dashed var(--indigo-5)",
              borderRadius: "12px",
              background:
                "linear-gradient(135deg, rgba(99, 102, 241, 0.04) 0%, rgba(168, 85, 247, 0.04) 100%)",
              backdropFilter: "blur(4px)",
            }}
          >
            <Flex
              direction="column"
              gap="2"
              align="center"
              style={{ textAlign: "center" }}
            >
              <Text size="3" weight="bold" color="indigo">
                🔒 Free Message Limit Reached
              </Text>
              <Text size="1" color="gray" style={{ maxWidth: "340px" }}>
                You have sent all 5 free messages. Unlock unlimited chats with
                {ownerName ? `${ownerName}\u2019s` : "this"} Digital Twin by entering a passcode or an API key
                below.
              </Text>
              <Flex direction="column" gap="2" width="100%" mt="2">
                <TextField.Root
                  placeholder="Enter passcode (e.g. developer)..."
                  type="password"
                  size="2"
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "developer") {
                      localStorage.setItem("dev_passcode", "developer");
                      setPasscode("developer");
                      setIsAuthenticated(true);
                      setFreeMessagesCount(0);
                    }
                  }}
                />
                <Text size="1" color="gray">
                  Or enter your own Groq/Gemini API Key:
                </Text>
                <TextField.Root
                  placeholder="Groq or Gemini API Key..."
                  size="2"
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    if (val.startsWith("gsk_") || val.startsWith("AIzaSy")) {
                      localStorage.setItem("custom_api_key", val);
                      setCustomKey(val);
                      setIsAuthenticated(true);
                      setFreeMessagesCount(0);
                    }
                  }}
                />
              </Flex>
            </Flex>
          </Box>
        ) : (
          <form onSubmit={handleSubmit} style={{ marginTop: "auto" }}>
            <TextField.Root
              size="3"
              placeholder="Send a message..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isLoading}
            >
              <TextField.Slot pr="1" side="right">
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

                <Flex align="center" gap="2">
                  {isAuthenticated ? (
                    <Text size="1" color="green" weight="bold">
                      ✓ Unlimited Access
                    </Text>
                  ) : (
                    <Text
                      size="1"
                      color="indigo"
                      style={{ cursor: "pointer", textDecoration: "underline" }}
                      onClick={() => setShowAuthForm(!showAuthForm)}
                    >
                      🔒 Free Tier: {5 - freeMessagesCount} left
                    </Text>
                  )}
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
        )}

        {/* Collapsible Authentication Form */}
        {showAuthForm && !isAuthenticated && (
          <Card variant="classic" style={{ marginTop: "8px", padding: "12px" }}>
            <Flex direction="column" gap="2">
              <Text size="1" weight="bold" color="indigo">
                Developer Authentication Panel
              </Text>
              <Text size="1" color="gray">
                Enter passcode or custom API key to enable unlimited messages.
              </Text>
              <Flex gap="2">
                <TextField.Root
                  placeholder="Passcode..."
                  type="password"
                  style={{ flexGrow: 1 }}
                  size="1"
                  onChange={(e) => {
                    if (e.target.value === "developer") {
                      localStorage.setItem("dev_passcode", "developer");
                      setPasscode("developer");
                      setIsAuthenticated(true);
                      setFreeMessagesCount(0);
                      setShowAuthForm(false);
                    }
                  }}
                />
                <TextField.Root
                  placeholder="API Key..."
                  style={{ flexGrow: 1 }}
                  size="1"
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    if (val.startsWith("gsk_") || val.startsWith("AIzaSy")) {
                      localStorage.setItem("custom_api_key", val);
                      setCustomKey(val);
                      setIsAuthenticated(true);
                      setFreeMessagesCount(0);
                      setShowAuthForm(false);
                    }
                  }}
                />
                <IconButton
                  size="1"
                  color="gray"
                  variant="ghost"
                  onClick={() => setShowAuthForm(false)}
                >
                  ✕
                </IconButton>
              </Flex>
            </Flex>
          </Card>
        )}
      </Flex>
    </Card>
  );
}
