"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, Grid, SegmentedControl, Table, Text } from "@radix-ui/themes";
import { ReloadIcon } from "@radix-ui/react-icons";
import { adminJson, errorText } from "./admin_fetch";
import { Empty, Panel, Problem } from "./Panel";

type DayStats = {
  day: string;
  answers: number;
  groundingFailRate: number | null;
  uncheckedRate: number | null;
  idkRate: number | null;
  thumbsDown: number;
  thumbsUp: number;
  thumbsDownRate: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  avgTokens: number | null;
  avgTopScore: number | null;
  judged: number;
  faithfulRate: number | null;
  answeredRate: number | null;
};

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const secs = (v: number | null) => (v === null ? "—" : `${(v / 1000).toFixed(1)} s`);
const num = (v: number | null) => (v === null ? "—" : Math.round(v).toLocaleString());

/** Fewer votes or grades than this say nothing yet, so they get no colour. */
const ENOUGH = 10;
/** Past this share of unchecked answers, a low failure rate is no good news. */
const MOSTLY_UNCHECKED = 0.5;

/** Rates where higher is worse get a warning colour past a threshold. */
function tone(v: number | null, warn: number, bad: number): "gray" | "amber" | "red" | "green" {
  if (v === null) return "gray";
  return v >= bad ? "red" : v >= warn ? "amber" : "green";
}

const sample = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}${n < ENOUGH ? ", too few to rate" : ""}`;

function Tile({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: "gray" | "amber" | "red" | "green" }) {
  return (
    <Card size="1">
      <Text size="1" color="gray" as="p">{label}</Text>
      <Text size="5" weight="bold" as="p" color={color === "gray" ? undefined : color}>{value}</Text>
      {sub && <Text size="1" color="gray" as="p">{sub}</Text>}
    </Card>
  );
}

/**
 * Answer quality over time, from data/metrics/answers.jsonl: grounding
 * failures, 👎 rate, latency, tokens, retrieval and "I don't know" rate, plus
 * the nightly judge's scores.
 */
export function QualityDashboard() {
  const [range, setRange] = useState("14");
  const [data, setData] = useState<{ days: DayStats[]; total: DayStats } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const [refresh, setRefresh] = useState(0);

  // State is set only after the request returns, never synchronously in the effect.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const body = await adminJson<{ days: DayStats[]; total: DayStats }>(`/api/metrics?days=${range}`);
        if (cancelled) return;
        setData(body);
        setError("");
      } catch (err) {
        if (!cancelled) setError(errorText(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range, refresh]);

  const load = () => {
    setLoading(true);
    setRefresh((n) => n + 1);
  };

  const t = data?.total;

  const votes = t ? t.thumbsUp + t.thumbsDown : 0;
  const unchecked = t?.uncheckedRate ?? 0;

  return (
    <Panel
      title="Quality"
      about="How well the twin has been answering. A judge model also grades 20 random answers each night."
      actions={
        <>
          <SegmentedControl.Root size="1" value={range} onValueChange={setRange}>
            <SegmentedControl.Item value="1">Today</SegmentedControl.Item>
            <SegmentedControl.Item value="7">7 days</SegmentedControl.Item>
            <SegmentedControl.Item value="14">14 days</SegmentedControl.Item>
            <SegmentedControl.Item value="30">30 days</SegmentedControl.Item>
          </SegmentedControl.Root>
          <Button size="2" variant="soft" color="gray" onClick={load} loading={loading}>
            <ReloadIcon /> Refresh
          </Button>
        </>
      }
    >
      {error && <Problem>Couldn&apos;t load the numbers: {error}</Problem>}
      {!t && !error && <Empty>Loading…</Empty>}
      {t && t.answers === 0 && !error && <Empty>No answers in this period yet.</Empty>}

      {t && t.answers > 0 && (
        <>
          <Grid columns={{ initial: "2", md: "4" }} gap="2" mb="4">
            <Tile label="Answers" value={num(t.answers)} sub={`${t.thumbsUp} 👍 · ${t.thumbsDown} 👎`} />
            <Tile label="Failed the fact check" value={pct(t.groundingFailRate)} sub={`${pct(t.uncheckedRate)} of answers weren't checked in time`} color={unchecked >= MOSTLY_UNCHECKED ? "amber" : tone(t.groundingFailRate, 0.1, 0.25)} />
            <Tile label="👎 share of votes" value={pct(t.thumbsDownRate)} sub={sample(votes, "vote")} color={votes < ENOUGH ? "gray" : tone(t.thumbsDownRate, 0.2, 0.4)} />
            <Tile label={'Said "I don\'t know"'} value={pct(t.idkRate)} color={tone(t.idkRate, 0.15, 0.3)} />
            <Tile label="Typical answer time" value={secs(t.p50LatencyMs)} sub={`slowest 5% take over ${secs(t.p95LatencyMs)}`} color={tone(t.p95LatencyMs, 15000, 30000)} />
            <Tile label="Tokens per answer" value={num(t.avgTokens)} sub="all model calls, fact check included" />
            <Tile label="Best memory match" value={t.avgTopScore === null ? "—" : t.avgTopScore.toFixed(3)} sub="average top retrieval score" />
            <Tile label="Judge: true to memory" value={pct(t.faithfulRate)} sub={`${sample(t.judged, "answer")} · ${pct(t.answeredRate)} answered the question`} color={t.faithfulRate === null || t.judged < ENOUGH ? "gray" : t.faithfulRate < 0.8 ? "red" : t.faithfulRate < 0.9 ? "amber" : "green"} />
          </Grid>

          <Table.Root size="1" variant="surface">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Day</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Answers</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Failed check</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">👎 rate</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">{"I don't know"}</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Typical</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Slowest 5%</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Tokens</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Best match</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Judge</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data!.days.map((d) => (
                <Table.Row key={d.day}>
                  <Table.RowHeaderCell style={{ whiteSpace: "nowrap" }}>{d.day}</Table.RowHeaderCell>
                  <Table.Cell justify="end">{d.answers}</Table.Cell>
                  <Table.Cell justify="end"><Badge color={(d.uncheckedRate ?? 0) >= MOSTLY_UNCHECKED ? "gray" : tone(d.groundingFailRate, 0.1, 0.25)} variant="soft" title={`${pct(d.uncheckedRate)} not checked in time`}>{pct(d.groundingFailRate)}</Badge></Table.Cell>
                  <Table.Cell justify="end">{d.thumbsUp + d.thumbsDown ? pct(d.thumbsDownRate) : "—"}</Table.Cell>
                  <Table.Cell justify="end"><Badge color={tone(d.idkRate, 0.15, 0.3)} variant="soft">{pct(d.idkRate)}</Badge></Table.Cell>
                  <Table.Cell justify="end">{secs(d.p50LatencyMs)}</Table.Cell>
                  <Table.Cell justify="end">{secs(d.p95LatencyMs)}</Table.Cell>
                  <Table.Cell justify="end">{num(d.avgTokens)}</Table.Cell>
                  <Table.Cell justify="end">{d.avgTopScore === null ? "—" : d.avgTopScore.toFixed(3)}</Table.Cell>
                  <Table.Cell justify="end">{d.judged ? `${pct(d.faithfulRate)} (${d.judged})` : "—"}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </>
      )}
    </Panel>
  );
}
