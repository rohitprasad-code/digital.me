"use client";

import { useState } from "react";
import { Button, Flex, IconButton, Text, TextField } from "@radix-ui/themes";

type State = "idle" | "commenting" | "sending" | "done" | "error";

/**
 * 👍 / 👎 under an answer. A 👍 is sent at once; a 👎 asks for an optional
 * comment first. Feedback names only the answer's trace id.
 */
export function AnswerFeedback({ traceId }: { traceId: string }) {
  const [state, setState] = useState<State>("idle");
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const [comment, setComment] = useState("");
  const [message, setMessage] = useState("");

  const send = async (r: "up" | "down", text?: string) => {
    setRating(r);
    setState("sending");
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ traceId, rating: r, comment: text?.trim() || undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setState("done");
      setMessage(r === "up" ? "Thanks!" : "Thanks, it's flagged for review.");
    } catch (err) {
      setState("error");
      setMessage(err instanceof Error ? err.message : "Couldn't send feedback.");
    }
  };

  if (state === "done" || state === "error") {
    return (
      <Text size="1" color={state === "error" ? "red" : "gray"} mt="1" as="p">
        {rating === "up" ? "👍" : "👎"} {message}
      </Text>
    );
  }

  if (state === "commenting") {
    return (
      <Flex gap="2" mt="2" align="center">
        <TextField.Root
          size="1"
          placeholder="What was wrong? (optional)"
          value={comment}
          maxLength={1000}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send("down", comment)}
          style={{ flexGrow: 1 }}
          autoFocus
          aria-label="What was wrong with this answer"
        />
        <Button size="1" variant="soft" color="red" onClick={() => send("down", comment)}>
          Send
        </Button>
        <Button size="1" variant="ghost" color="gray" onClick={() => setState("idle")}>
          Cancel
        </Button>
      </Flex>
    );
  }

  return (
    <Flex gap="1" mt="1">
      <IconButton
        size="1"
        variant="ghost"
        color="gray"
        aria-label="Good answer"
        title="Good answer"
        disabled={state === "sending"}
        onClick={() => send("up")}
      >
        👍
      </IconButton>
      <IconButton
        size="1"
        variant="ghost"
        color="gray"
        aria-label="Bad answer"
        title="Bad answer"
        disabled={state === "sending"}
        onClick={() => setState("commenting")}
      >
        👎
      </IconButton>
    </Flex>
  );
}
