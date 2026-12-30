"use client";

import { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import {
  ScrollArea,
  TextArea,
  IconButton,
  Box,
  Flex,
  Text,
  Select,
  Button,
  Spinner,
} from "@radix-ui/themes";
import { ArrowDownIcon, PaperPlaneIcon, PlusIcon, StopIcon } from "@radix-ui/react-icons";
import type { Viewer } from "@/memory/visibility";
import { initialsOf, useModes, type Mode } from "./useModes";
import { stripCitations } from "@/model/middleware/citations";
import { EVENT_STREAM_TYPE, readEvents } from "@/utils/chat_events";
import { loadChat, newSessionId, retryWhen, saveChat, turnsToSend, type Message } from "@/utils/chat_session";
import { stopSpeaking } from "@/utils/speech";
import { viewerHeaders } from "./admin_fetch";
import { Bubble, ChatMessage, Starters } from "./ChatMessage";
import { VoiceInput } from "./VoiceInput";

/** How close to the end (px) still counts as reading the newest message. */
const NEAR_END = 80;

/** Whose answers the owner can check: the server then uses only what that person may see. */
const ANSWER_AS: { id: Viewer; label: string; notice?: string }[] = [
  { id: "owner", label: "Me (everything)" },
  { id: "recruiter", label: "A recruiter with a key", notice: "Preview: only what a recruiter with a key can be told." },
  { id: "public", label: "Any visitor", notice: "Preview: only what any visitor can be told." },
];

export function ChatInterface({ isOwner }: { isOwner: boolean }) {
  const [mode, setMode] = useState<Mode>("default");
  const [answerAs, setAnswerAs] = useState<Viewer>("owner");
  const preview = isOwner ? ANSWER_AS.find((a) => a.id === answerAs)?.notice : undefined;
  const { modes: modeOptions, owner } = useModes();
  const currentMode = modeOptions.find((m) => m.id === mode) ?? modeOptions[0];
  const starters = currentMode.starters;
  const initials = initialsOf(owner);
  // The conversation of this tab, kept over a reload.
  const [saved] = useState(loadChat);
  const [messages, setMessages] = useState<Message[]>(saved.messages);
  // Groups this conversation's turns into one session in the traces.
  const [sessionId, setSessionId] = useState(saved.sessionId);
  // What the server is doing right now, e.g. "Checking GitHub…".
  const [step, setStep] = useState("");
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  // One controller per request; Stop aborts it, which also cancels the server's work.
  const abortRef = useRef<AbortController | null>(null);
  const [availableModels, setAvailableModels] = useState<
    { id: string; name: string }[]
  >([]);
  const [selectedModel, setSelectedModel] = useState<string>("groq");
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastMessageRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Follow new messages until the reader scrolls up; `atEnd` shows the way back.
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const scrolledOnceRef = useRef(false);
  const [atEnd, setAtEnd] = useState(true);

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

  useEffect(() => saveChat({ sessionId, messages }), [sessionId, messages]);

  const scrollToEnd = (smooth: boolean) => {
    const view = viewportRef.current;
    if (!view) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // An answer taller than the window is shown from its first line, not its last.
    const last = lastMessageRef.current;
    const tall = !isLoading && last && last.offsetHeight > view.clientHeight;
    const top = tall ? view.scrollTop + last.getBoundingClientRect().top - view.getBoundingClientRect().top - 8 : view.scrollHeight;
    view.scrollTo({ top, behavior: smooth && !calm ? "smooth" : "auto" });
  };

  useLayoutEffect(() => {
    if (!mounted || !followRef.current) return;
    // A restored conversation opens at its end; only later messages glide in.
    scrollToEnd(scrolledOnceRef.current);
    scrolledOnceRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scrolls when the content changes, not when the function does
  }, [mounted, messages, isLoading, step]);

  const handleScroll = () => {
    const view = viewportRef.current;
    if (!view) return;
    const near = view.scrollHeight - view.scrollTop - view.clientHeight < NEAR_END;
    // A smooth scroll passes through places far from the end, so only moving up stops the following.
    if (near) followRef.current = true;
    else if (view.scrollTop < lastTopRef.current) followRef.current = false;
    lastTopRef.current = view.scrollTop;
    setAtEnd(near);
  };

  const addNotice = (content: string, retry?: string) =>
    setMessages((prev) => [...prev, { role: "assistant", content, uiOnly: true, retry }]);

  /** `earlier` is the conversation the question is added to. */
  const ask = async (question: string, { spoken = false, earlier = messages }: { spoken?: boolean; earlier?: Message[] } = {}) => {
    if (!question.trim() || abortRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;
    // False once "New chat" has moved on: a late reply must not land in the new conversation.
    const current = () => abortRef.current === controller;
    followRef.current = true;
    setMessages([...earlier, { role: "user", content: question }]);
    setStep("");
    setIsLoading(true);

    const startedAt = performance.now();
    let firstStepAt: number | null = null;

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: EVENT_STREAM_TYPE,
          ...viewerHeaders(isOwner && answerAs !== "owner" ? answerAs : undefined),
          "x-session-id": sessionId,
        },
        signal: controller.signal,
        // The model has no memory between requests: the conversation is re-sent each turn.
        body: JSON.stringify({ messages: turnsToSend(earlier, question), mode, provider: selectedModel }),
      });

      if (!response.ok) {
        const { error, reason } = await response.json().catch(() => ({ error: "", reason: "" }));
        if (!current()) return;
        if (response.status === 429) {
          addNotice(`⚠️ ${error || "You've sent a lot of messages."} Please try again ${retryWhen(Number(response.headers.get("Retry-After")))}.`, question);
        } else if (reason === "message-too-long") {
          // Back into the box to be shortened, instead of being lost.
          setMessages([...earlier, { role: "assistant", content: `⚠️ ${error}`, uiOnly: true }]);
          setInput((typed) => typed || question);
        } else {
          addNotice(`⚠️ ${error || "Something went wrong."}`, question);
        }
        return;
      }
      if (!response.body) throw new Error("Empty reply");

      // Replies settled before any work started (moderation) come as plain text.
      if (!response.headers.get("content-type")?.includes(EVENT_STREAM_TYPE)) {
        const text = await response.text();
        if (current()) addNotice(text);
        return;
      }

      let finished = false;
      await readEvents(response.body, (event) => {
        if (!current()) return;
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
          addNotice(`⚠️ ${event.error}`, question);
        }
      });
      if (!current()) return;
      if (!finished) throw new Error("The reply ended early");

      console.info(
        `[chat] first step ${Math.round((firstStepAt ?? performance.now()) - startedAt)}ms, total ${Math.round(performance.now() - startedAt)}ms`,
      );
    } catch (error) {
      if (!current()) return;
      if (controller.signal.aborted) {
        addNotice("⏹ Stopped.", question);
        console.info(`[chat] stopped after ${Math.round(performance.now() - startedAt)}ms`);
        return;
      }
      console.error("Chat error:", error);
      addNotice("⚠️ Connection interrupted.", question);
    } finally {
      if (current()) {
        abortRef.current = null;
        setIsLoading(false);
      }
    }
  };

  /** Typed or picked: the cursor stays in the box, except on phones, where that opens the keyboard. */
  const send = (question: string, earlier?: Message[]) => {
    if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
    void ask(question, { earlier });
  };

  const submit = () => {
    if (!input.trim() || isLoading) return;
    send(input);
    setInput("");
  };

  const newChat = () => {
    const running = abortRef.current;
    abortRef.current = null; // first, so the cancelled request leaves the new chat alone
    running?.abort();
    stopSpeaking();
    followRef.current = true;
    setIsLoading(false);
    setMessages([]);
    setSessionId(newSessionId());
    inputRef.current?.focus();
  };

  const handleStop = () => abortRef.current?.abort();

  if (!mounted) {
    return (
      <Flex align="center" justify="center" height="100%">
        <Spinner size="3" />
      </Flex>
    );
  }

  return (
    <div className="chat">
      <Flex direction="column" height="100%">
        <Box position="relative" mb="3" style={{ flexGrow: 1, minHeight: 0 }}>
          <ScrollArea ref={viewportRef} onScroll={handleScroll} type="auto" scrollbars="vertical" style={{ height: "100%" }}>
            <Flex direction="column" gap="4" pb="4" pr="4" role="log" aria-label="Conversation">
              <Bubble from="assistant" initials={initials}>
                <Text size="2" as="p">
                  Hi! I&apos;m {owner ? `${owner}'s` : "an"} AI twin. Ask me about work, projects or life outside work.
                </Text>
                <Text size="1" color="gray" as="p" mt="1">
                  You&apos;re talking to an AI, not {owner || "a person"}. It can be wrong, so check anything important.
                </Text>
              </Bubble>
              {messages.length === 0 && <Starters questions={starters} onPick={(q) => send(q)} />}

              {messages.map((msg, index) => {
                const newest = index === messages.length - 1 && !isLoading;
                const { retry } = msg;
                return (
                  <ChatMessage
                    key={index}
                    ref={index === messages.length - 1 ? lastMessageRef : undefined}
                    message={msg}
                    initials={initials}
                    suggestions={msg.idk && newest ? starters.filter((q) => !messages.some((m) => m.content === q)) : []}
                    onAsk={(q) => send(q)}
                    // The unanswered question and this notice make way for the new attempt.
                    onRetry={retry && newest ? () => send(retry, messages.slice(0, -2)) : undefined}
                  />
                );
              })}

              {isLoading && (
                <Bubble from="assistant" initials={initials}>
                  <Text size="2" color="gray" className="animate-pulse" role="status" aria-live="polite">
                    {step || "Thinking…"}
                  </Text>
                </Bubble>
              )}
            </Flex>
          </ScrollArea>
          {!atEnd && (
            <IconButton
              className="chat-to-end"
              size="2"
              radius="full"
              variant="solid"
              color="gray"
              type="button"
              onClick={() => viewportRef.current?.scrollTo({ top: viewportRef.current.scrollHeight, behavior: "smooth" })}
              aria-label="Go to the newest message"
              title="Go to the newest message"
            >
              <ArrowDownIcon />
            </IconButton>
          )}
        </Box>

        {preview && (
          <Text size="1" color="amber" as="p" mb="2">
            {preview}
          </Text>
        )}

        {/* Input Form */}
        {
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <Flex gap="2" align="end">
              <TextArea
                ref={inputRef}
                className="chat-input"
                size="2"
                rows={1}
                resize="none"
                placeholder={owner ? `Ask about ${owner.split(/\s+/)[0]}…` : "Ask a question…"}
                aria-label="Message"
                enterKeyHint="send"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  // Shift+Enter is a new line; Enter while composing (Hindi, Japanese…) picks a word.
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  submit();
                }}
              />
              <VoiceInput
                disabled={isLoading}
                onText={(text) => void ask(text, { spoken: true })}
                onError={(message) => addNotice(`⚠️ ${message}`)}
              />
              {isLoading ? (
                <IconButton size="2" variant="solid" color="red" type="button" onClick={handleStop} aria-label="Stop generating">
                  <StopIcon />
                </IconButton>
              ) : (
                <IconButton size="2" variant="solid" color="indigo" type="submit" disabled={!input.trim()} aria-label="Send message">
                  <PaperPlaneIcon />
                </IconButton>
              )}
            </Flex>
            <Flex justify="between" align="center" mt="2" gapX="4" gapY="2" wrap="wrap">
              <Flex align="center" gapX="4" gapY="2" wrap="wrap">
                <Picker label="Mode" value={mode} onChange={setMode} options={modeOptions} title={currentMode.description} />
                {isOwner && (
                  <Picker
                    label="Answer for"
                    value={answerAs}
                    onChange={(id) => {
                      // Earlier answers may hold things the new viewer can't see, so they can't stay in the conversation.
                      setAnswerAs(id as Viewer);
                      newChat();
                    }}
                    options={ANSWER_AS}
                    title="Check what others are told. Switching starts a new chat."
                  />
                )}
                {availableModels.length > 1 && (
                  <Picker
                    label="Model"
                    value={selectedModel}
                    onChange={setSelectedModel}
                    options={availableModels.map((m) => ({ id: m.id, label: m.name }))}
                  />
                )}
              </Flex>
              {messages.length > 0 && (
                <Button size="1" variant="ghost" color="gray" type="button" onClick={newChat}>
                  <PlusIcon /> New chat
                </Button>
              )}
            </Flex>
          </form>
        }

      </Flex>
    </div>
  );
}

function Picker({ label, value, onChange, options, title }: { label: string; value: string; onChange: (id: string) => void; options: { id: string; label: string }[]; title?: string }) {
  return (
    <Flex align="center" gap="2" title={title}>
      <Text size="1" color="gray" aria-hidden>
        {label}
      </Text>
      <Select.Root size="1" value={value} onValueChange={onChange}>
        <Select.Trigger variant="ghost" aria-label={label} />
        <Select.Content>
          {options.map((option) => (
            <Select.Item key={option.id} value={option.id}>
              {option.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </Flex>
  );
}
