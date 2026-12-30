"use client";

import { useState, type ReactNode, type Ref } from "react";
import { Avatar, Badge, Box, Button, Flex, IconButton, Text } from "@radix-ui/themes";
import { CheckIcon, CopyIcon, ReloadIcon } from "@radix-ui/react-icons";
import type { Message } from "@/utils/chat_session";
import { AnswerFeedback } from "./AnswerFeedback";
import { AnswerText } from "./AnswerText";
import { SpeakButton } from "./VoiceInput";
import { sourceLabel } from "./source_label";

/** One speech bubble: the twin's on the left with its avatar, the visitor's on the right. */
export function Bubble({ from, initials, children, ref }: { from: "user" | "assistant"; initials: string; children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  const mine = from === "user";
  return (
    <Flex ref={ref} justify={mine ? "end" : "start"} className="chat-bubble">
      {!mine && <Avatar fallback={initials} size="2" color="indigo" radius="full" mr="2" />}
      <Box
        style={{
          maxWidth: "85%",
          minWidth: 0,
          backgroundColor: mine ? "var(--indigo-9)" : "var(--gray-3)",
          color: mine ? "white" : "var(--gray-12)",
          borderRadius: "12px",
          borderTopRightRadius: mine ? "2px" : "12px",
          borderTopLeftRadius: mine ? "12px" : "2px",
          padding: "12px 16px",
          lineHeight: "1.5",
          overflowWrap: "anywhere",
        }}
      >
        {children}
      </Box>
    </Flex>
  );
}

/** Example questions as buttons; a click asks the question. */
export function Starters({ questions, onPick }: { questions: string[]; onPick: (question: string) => void }) {
  return (
    <Flex gap="2" wrap="wrap">
      {questions.map((q) => (
        <Button key={q} size="2" variant="soft" radius="full" className="starter" type="button" onClick={() => onPick(q)}>
          {q}
        </Button>
      ))}
    </Flex>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  // Browsers only allow copying on https and localhost.
  if (!navigator.clipboard) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Permission refused: the text can still be selected by hand.
    }
  };
  return (
    <IconButton size="1" variant="ghost" color="gray" type="button" onClick={() => void copy()} aria-label={copied ? "Copied" : "Copy answer"} title={copied ? "Copied" : "Copy answer"}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </IconButton>
  );
}

interface ChatMessageProps {
  message: Message;
  initials: string;
  /** Example questions for an answer that didn't know; empty shows none. */
  suggestions: string[];
  onAsk: (question: string) => void;
  /** Set only while the question can be asked again. */
  onRetry?: () => void;
  ref?: Ref<HTMLDivElement>;
}

export function ChatMessage({ message, initials, suggestions, onAsk, onRetry, ref }: ChatMessageProps) {
  if (message.role === "user") {
    return (
      <Bubble from="user" initials={initials} ref={ref}>
        <Text as="div" size="2" style={{ whiteSpace: "pre-wrap" }}>
          {message.content}
        </Text>
      </Bubble>
    );
  }
  return (
    <Bubble from="assistant" initials={initials} ref={ref}>
      <Text as="div" size="2">
        <AnswerText text={message.content} />
      </Text>
      {message.sources && message.sources.length > 0 && (
        <Flex gap="1" wrap="wrap" mt="2" align="center">
          <Text size="1" color="gray">
            From:
          </Text>
          {message.sources.map((src) => (
            <Badge key={src.id} color="gray" variant="surface" radius="full" title={src.section}>
              {sourceLabel(src.source)}: {src.section.length > 32 ? `${src.section.slice(0, 32)}…` : src.section}
            </Badge>
          ))}
        </Flex>
      )}
      {suggestions.length > 0 && (
        <Box mt="2">
          <Text size="1" color="gray" as="p" mb="1">
            Here&apos;s what I can help with:
          </Text>
          <Starters questions={suggestions} onPick={onAsk} />
        </Box>
      )}
      {onRetry && (
        <Button size="1" variant="soft" type="button" mt="2" onClick={onRetry}>
          <ReloadIcon /> Try again
        </Button>
      )}
      {!message.uiOnly && (
        <Flex align="center" gap="3" mt="1">
          {message.traceId && <AnswerFeedback key={message.traceId} traceId={message.traceId} />}
          <CopyButton text={message.content} />
          <SpeakButton text={message.content} auto={message.spoken} />
        </Flex>
      )}
    </Bubble>
  );
}
