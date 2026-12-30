"use client";

import { useDeferredValue, useEffect, useState } from "react";
import { Badge, Button, Card, Flex, Select, Text, TextField } from "@radix-ui/themes";
import { MagnifyingGlassIcon, ReloadIcon } from "@radix-ui/react-icons";
import { errorText, viewerHeaders } from "./admin_fetch";
import { Empty, Panel, Problem } from "./Panel";
import { sourceLabel } from "./source_label";

interface MemoryDoc {
  id: string;
  filePath?: string;
  content: string;
  metadata: { category?: string; source?: string; visibility?: string };
  occurredAt?: string;
}

const PAGE_SIZE = 30;
/** Longer text starts folded. */
const FOLD_CHARS = 280;
const FOLD_LINES = 3;
const folded = (text: string) => text.split("\n").slice(0, FOLD_LINES).join("\n").slice(0, FOLD_CHARS).trimEnd();

const WHO = {
  public: { label: "Everyone", color: "green" },
  recruiter: { label: "Recruiters", color: "amber" },
  private: { label: "Only me", color: "red" },
} as const;

const KINDS: Record<string, string> = {
  static: "Profile and documents",
  dynamic: "Synced from apps",
  conversational: "Approved from chats",
  system: "System",
};

const whoOf = (doc: MemoryDoc) => WHO[doc.metadata.visibility as keyof typeof WHO] ?? WHO.private;
const kindOf = (doc: MemoryDoc) => doc.metadata.category ?? "system";

async function fetchDocuments(): Promise<MemoryDoc[]> {
  const res = await fetch("/api/documents", { headers: viewerHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.documents ?? [];
}

/** What the twin can answer from, and who may be told it. */
export function MemoryExplorer() {
  const [documents, setDocuments] = useState<MemoryDoc[] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("all");
  const [who, setWho] = useState("all");
  const [shown, setShown] = useState(PAGE_SIZE);
  const words = useDeferredValue(search).trim().toLowerCase();

  useEffect(() => {
    let alive = true;
    fetchDocuments()
      .then((docs) => {
        if (!alive) return;
        setDocuments(docs);
        setError("");
      })
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, [reload]);

  const refresh = () => {
    setDocuments(null);
    setReload((n) => n + 1);
  };

  const all = documents ?? [];
  const kinds = [...new Set(all.map(kindOf))].sort();
  const found = all.filter(
    (doc) =>
      (kind === "all" || kindOf(doc) === kind) &&
      (who === "all" || whoOf(doc).label === who) &&
      (!words || `${doc.content}\n${doc.filePath ?? ""}`.toLowerCase().includes(words)),
  );

  return (
    <Panel
      title="Memory"
      about="Everything the twin can answer from, and who it may tell."
      actions={
        <Button size="2" variant="soft" color="gray" onClick={refresh} disabled={!documents && !error}>
          <ReloadIcon /> Refresh
        </Button>
      }
    >
      <Flex gap="2" mb="3" wrap="wrap" align="center">
        <TextField.Root className="grow-field" placeholder="Search memory" aria-label="Search memory" value={search} onChange={(e) => setSearch(e.target.value)}>
          <TextField.Slot>
            <MagnifyingGlassIcon />
          </TextField.Slot>
        </TextField.Root>
        <Select.Root value={kind} onValueChange={setKind}>
          <Select.Trigger aria-label="Kind of memory" />
          <Select.Content>
            <Select.Item value="all">All kinds</Select.Item>
            {kinds.map((k) => (
              <Select.Item key={k} value={k}>
                {KINDS[k] ?? k}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        <Select.Root value={who} onValueChange={setWho}>
          <Select.Trigger aria-label="Who may be told" />
          <Select.Content>
            <Select.Item value="all">Any audience</Select.Item>
            {Object.values(WHO).map(({ label }) => (
              <Select.Item key={label} value={label}>
                {label}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </Flex>

      {error && <Problem>Couldn&apos;t load memory: {error}</Problem>}
      {!documents ? (
        !error && <Empty>Loading…</Empty>
      ) : found.length === 0 ? (
        <Empty>{all.length ? "Nothing matches. Try other words or filters." : "Memory is empty. Add documents or links in Settings, under Knowledge."}</Empty>
      ) : (
        <Flex direction="column" gap="2">
          <Text size="1" color="gray" role="status">
            {found.length === all.length ? `${all.length} pieces` : `${found.length} of ${all.length} pieces`}
          </Text>
          {found.slice(0, shown).map((doc) => (
            <MemoryCard key={doc.id} doc={doc} />
          ))}
          {found.length > shown && (
            <Button variant="soft" color="gray" onClick={() => setShown((n) => n + PAGE_SIZE)}>
              Show more ({found.length - shown} left)
            </Button>
          )}
        </Flex>
      )}
    </Panel>
  );
}

function MemoryCard({ doc }: { doc: MemoryDoc }) {
  const content = doc.content.trim();
  const short = folded(content);
  const long = short !== content;
  const [open, setOpen] = useState(false);
  const who = whoOf(doc);
  return (
    <Card>
      <Flex gap="2" align="center" mb="1" wrap="wrap">
        <Text size="2" weight="medium" title={doc.filePath}>
          {sourceLabel(doc.metadata.source ?? doc.filePath ?? "")}
        </Text>
        <Badge color={who.color} title="Who may be told this">
          {who.label}
        </Badge>
        {doc.occurredAt && (
          <Text size="1" color="gray">
            {new Date(doc.occurredAt).toLocaleDateString()}
          </Text>
        )}
      </Flex>
      <Text as="p" size="2" color="gray" className="wrap-text">
        {long && !open ? `${short}…` : content}
      </Text>
      {long && (
        <Button size="1" variant="ghost" mt="2" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Show less" : "Show all"}
        </Button>
      )}
    </Card>
  );
}
