"use client";

import { useState } from "react";
import { Badge, Button, Card, Flex, Heading, Text, TextArea } from "@radix-ui/themes";
import { adminJson, errorText } from "./admin_fetch";

export interface Fact {
  id: string;
  text: string;
  confidence: number;
  createdAt: string;
  sourceMessage: string;
}

/** Facts proposed from chats; only approved ones are embedded into memory. */
export function PendingFacts({ facts, onResolved }: { facts: Fact[]; onResolved: (id: string) => void }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resolve = async (fact: Fact, action: "approve" | "reject") => {
    setBusy(fact.id);
    setError(null);
    try {
      const text = drafts[fact.id];
      await adminJson("/api/facts", { json: { id: fact.id, action, text: text !== fact.text ? text : undefined } });
      onResolved(fact.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  if (facts.length === 0) return null;

  return (
    <Card mb="4">
      <Flex direction="column" gap="3">
        <div>
          <Heading as="h3" size="3">New facts from chats ({facts.length})</Heading>
          <Text size="1" color="gray">The twin remembers a fact only after you approve it. You can edit it first.</Text>
        </div>
        {error && <Text size="1" color="red">{error}</Text>}
        {facts.map((fact) => (
          <Flex key={fact.id} direction="column" gap="2" style={{ borderTop: "1px solid var(--gray-a5)", paddingTop: 8 }}>
            <TextArea
              value={drafts[fact.id] ?? fact.text}
              onChange={(e) => setDrafts((d) => ({ ...d, [fact.id]: e.target.value }))}
              rows={2}
              aria-label="Fact"
            />
            <Text size="1" color="gray">
              From: &ldquo;{fact.sourceMessage.slice(0, 160)}&rdquo;
            </Text>
            <Flex gap="2" align="center">
              <Badge color={fact.confidence >= 0.8 ? "green" : fact.confidence >= 0.5 ? "amber" : "red"}>
                confidence {fact.confidence.toFixed(2)}
              </Badge>
              <Button size="1" disabled={busy === fact.id} onClick={() => resolve(fact, "approve")}>
                Approve
              </Button>
              <Button size="1" color="red" variant="soft" disabled={busy === fact.id} onClick={() => resolve(fact, "reject")}>
                Reject
              </Button>
            </Flex>
          </Flex>
        ))}
      </Flex>
    </Card>
  );
}
