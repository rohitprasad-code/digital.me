"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, Flex, SegmentedControl, Text, TextArea } from "@radix-ui/themes";
import { CheckCircledIcon, Pencil1Icon, ReloadIcon } from "@radix-ui/react-icons";
import { needsReview, type GroundingLog } from "@/utils/review";
import { adminJson, errorText } from "./admin_fetch";
import { Empty, Panel, Problem } from "./Panel";
import { PendingFacts, type Fact } from "./PendingFacts";

type Show = "open" | "all";
const PAGE_SIZE = 20;

const fetchLogs = async (show: Show) =>
  (await adminJson<{ logs: GroundingLog[] }>(`/api/hallucinations${show === "open" ? "?status=open" : ""}`)).logs;
const fetchFacts = async () => (await adminJson<{ facts: Fact[] }>("/api/facts?status=pending")).facts;

function verdict(log: GroundingLog): { color: "green" | "gray" | "amber" | "red"; text: string } {
  if (log.isSafe) return { color: "green", text: "Passed" };
  if (log.corrected) return { color: "gray", text: "Resolved" };
  if (log.proposedCorrection) return { color: "amber", text: "Correction drafted" };
  return { color: "red", text: "Failed the fact check" };
}

/** Everything that waits for the owner: facts from chats and answers that failed the fact check. */
export function ReviewPanel({ onCount }: { onCount: (count: number) => void }) {
  const [show, setShow] = useState<Show>("open");
  const [logs, setLogs] = useState<GroundingLog[] | null>(null);
  const [facts, setFacts] = useState<Fact[]>([]);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [drafting, setDrafting] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([fetchLogs(show), fetchFacts()])
      .then(([newLogs, newFacts]) => {
        if (!alive) return;
        setLogs(newLogs);
        setFacts(newFacts);
        setError("");
      })
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, [show, reload]);

  const open = logs?.filter(needsReview) ?? [];
  const waiting = logs ? open.length + facts.length : null;
  useEffect(() => {
    if (waiting !== null) onCount(waiting);
  }, [waiting, onCount]);

  const refresh = () => {
    setLogs(null);
    setReload((n) => n + 1);
  };

  const draft = async () => {
    setDrafting(true);
    setNotice("");
    setError("");
    try {
      const { count } = await adminJson<{ count: number }>("/api/hallucinations/correct", { method: "POST" });
      setNotice(count ? `Drafted ${count} correction${count === 1 ? "" : "s"}. Check each one below.` : "Nothing new to draft.");
      setReload((n) => n + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setDrafting(false);
    }
  };

  const undrafted = open.filter((log) => !log.proposedCorrection).length;
  // A resolved answer leaves the open list at once.
  const visible = show === "open" ? open : (logs ?? []);

  return (
    <Panel
      title="Review"
      about="Facts and corrections the twin wants to remember. Nothing is saved until you approve it."
      actions={
        <>
          {undrafted > 0 && (
            <Button size="2" onClick={() => void draft()} loading={drafting} title="Asks the model to write a correction for each answer that failed the check">
              <Pencil1Icon /> Draft corrections
            </Button>
          )}
          <Button size="2" variant="soft" color="gray" onClick={refresh} disabled={!logs && !error}>
            <ReloadIcon /> Refresh
          </Button>
        </>
      }
    >
      {error && <Problem>{error}</Problem>}
      {notice && (
        <Text size="2" color="green" as="p" mb="3" role="status">
          {notice}
        </Text>
      )}
      <PendingFacts facts={facts} onResolved={(id) => setFacts((all) => all.filter((f) => f.id !== id))} />

      <SegmentedControl.Root
        size="1"
        mb="3"
        value={show}
        onValueChange={(next) => {
          setLogs(null);
          setShown(PAGE_SIZE);
          setShow(next as Show);
        }}
      >
        <SegmentedControl.Item value="open">Needs review{logs ? ` (${open.length})` : ""}</SegmentedControl.Item>
        <SegmentedControl.Item value="all">All checked answers</SegmentedControl.Item>
      </SegmentedControl.Root>

      {!logs ? (
        !error && <Empty>Loading…</Empty>
      ) : visible.length === 0 ? (
        <Empty>{show === "open" ? "Nothing to review. Answers that fail the fact check show up here." : "No checked answers yet. They show up here after someone chats."}</Empty>
      ) : (
        <Flex direction="column" gap="3">
          {visible.slice(0, shown).map((log) => (
            <LogCard key={log.id} log={log} onResolved={() => setLogs((all) => all?.map((l) => (l.id === log.id ? { ...l, corrected: true } : l)) ?? null)} />
          ))}
          {visible.length > shown && (
            <Button variant="soft" color="gray" onClick={() => setShown((n) => n + PAGE_SIZE)}>
              Show more ({visible.length - shown} left)
            </Button>
          )}
        </Flex>
      )}
    </Panel>
  );
}

function LogCard({ log, onResolved }: { log: GroundingLog; onResolved: () => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { color, text } = verdict(log);

  const resolve = async (action: "approve" | "dismiss") => {
    setBusy(true);
    setError("");
    try {
      await adminJson("/api/hallucinations/resolve", { json: { id: log.id, action, text: edit ?? log.proposedCorrection ?? undefined } });
      onResolved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Card>
      <Flex gap="2" align="center" mb="2" wrap="wrap">
        <Badge color={color}>{text}</Badge>
        <Text size="1" color="gray">
          {new Date(log.createdAt).toLocaleString()}
        </Text>
      </Flex>
      <Text as="p" size="2" weight="medium" className="wrap-text">
        {log.query}
      </Text>
      <Text as="p" size="2" color="gray" mt="1" className="wrap-text">
        {log.response}
      </Text>
      {log.feedback && !log.isSafe && (
        <Text as="p" size="1" mt="2" className="wrap-text">
          <Text weight="medium">Why it failed: </Text>
          {log.feedback}
        </Text>
      )}
      {needsReview(log) && (
        <>
          {log.proposedCorrection && (
            <Text as="label" size="1" weight="medium">
              <Flex direction="column" gap="1" mt="3">
                Correction to remember
                <TextArea value={edit ?? log.proposedCorrection} onChange={(e) => setEdit(e.target.value)} rows={3} />
              </Flex>
            </Text>
          )}
          <Flex gap="2" mt="3" align="center" wrap="wrap">
            {log.proposedCorrection && (
              <Button size="1" color="green" onClick={() => void resolve("approve")} disabled={busy}>
                <CheckCircledIcon /> Approve
              </Button>
            )}
            <Button size="1" variant="soft" color="gray" onClick={() => void resolve("dismiss")} disabled={busy} title="The answer was fine, or isn't worth correcting">
              Dismiss
            </Button>
            {error && (
              <Text size="1" color="red" role="alert">
                {error}
              </Text>
            )}
          </Flex>
        </>
      )}
    </Card>
  );
}
