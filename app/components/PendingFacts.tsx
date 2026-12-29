"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, Flex, Text, TextArea } from "@radix-ui/themes";
import { adminFetch, viewerHeaders } from "./admin_fetch";

interface Fact {
  id: string;
  text: string;
  confidence: number;
  createdAt: string;
  sourceMessage: string;
}

/** Facts proposed from chats; only approved ones are embedded into memory. */
export function PendingFacts({ onApproved }: { onApproved?: () => void }) {
  const [facts, setFacts] = useState<Fact[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await fetch("/api/facts?status=pending", { headers: viewerHeaders() });
      const data = await res.json();
      setFacts(data.facts ?? []);
    } catch (err) {
      console.error("Failed to load pending facts:", err);
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/facts?status=pending", { headers: viewerHeaders() });
        const data = await res.json();
        setFacts(data.facts ?? []);
      } catch (err) {
        console.error("Failed to load pending facts:", err);
      }
    })();
  }, []);

  const resolve = async (fact: Fact, action: "approve" | "reject") => {
    setBusy(fact.id);
    setError(null);
    try {
      const text = drafts[fact.id];
      const res = await adminFetch("/api/facts", { id: fact.id, action, text: text !== fact.text ? text : undefined });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await load();
      if (action === "approve") onApproved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  if (facts.length === 0) return null;

  return (
    <Card variant="surface" style={{ flexShrink: 0, maxHeight: "40%", overflowY: "auto" }}>
      <Flex direction="column" gap="3">
        <Flex justify="between" align="center">
          <Text weight="bold">Pending facts ({facts.length})</Text>
          <Text size="1" color="gray">Proposed from chats. Only approved facts go into conversational memory.</Text>
        </Flex>
        {error && <Text size="1" color="red">{error}</Text>}
        {facts.map((fact) => (
          <Flex key={fact.id} direction="column" gap="2" style={{ borderTop: "1px solid var(--gray-a5)", paddingTop: 8 }}>
            <TextArea
              value={drafts[fact.id] ?? fact.text}
              onChange={(e) => setDrafts((d) => ({ ...d, [fact.id]: e.target.value }))}
              rows={2}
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
