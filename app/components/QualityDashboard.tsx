"use client";

import { useEffect, useState } from "react";
import { Badge, Box, Button, Card, Flex, Grid, ScrollArea, SegmentedControl, Table, Text } from "@radix-ui/themes";
import { adminRequest } from "./admin_fetch";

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

/** Rates where higher is worse get a warning colour past a threshold. */
function tone(v: number | null, warn: number, bad: number): "gray" | "amber" | "red" | "green" {
  if (v === null) return "gray";
  return v >= bad ? "red" : v >= warn ? "amber" : "green";
}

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
        const res = await adminRequest(`/api/metrics?days=${range}`);
        if (!res.ok) throw new Error(res.status === 403 ? "Admin token required." : `HTTP ${res.status}`);
        const body = await res.json();
        if (cancelled) return;
        setData(body);
        setError("");
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load metrics.");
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

  return (
    <Card size="3" style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Flex justify="between" align="center" mb="3" gap="3" wrap="wrap">
        <Box>
          <Text size="4" weight="bold" as="p">Answer quality</Text>
          <Text size="1" color="gray" as="p">From every answer the twin gave; the judge grades 20 random answers each night.</Text>
        </Box>
        <Flex gap="2" align="center">
          <SegmentedControl.Root size="1" value={range} onValueChange={setRange}>
            <SegmentedControl.Item value="1">Today</SegmentedControl.Item>
            <SegmentedControl.Item value="7">7 days</SegmentedControl.Item>
            <SegmentedControl.Item value="14">14 days</SegmentedControl.Item>
            <SegmentedControl.Item value="30">30 days</SegmentedControl.Item>
          </SegmentedControl.Root>
          <Button size="1" variant="soft" onClick={load} disabled={loading}>{loading ? "Loading…" : "Refresh"}</Button>
        </Flex>
      </Flex>

      {error && <Text color="red" size="2">{error}</Text>}
      {t && t.answers === 0 && !error && <Text color="gray" size="2">No answers recorded in this period yet.</Text>}

      {t && t.answers > 0 && (
        <ScrollArea type="auto" scrollbars="vertical" style={{ flexGrow: 1 }}>
          <Grid columns={{ initial: "2", md: "4" }} gap="2" mb="4">
            <Tile label="Answers" value={num(t.answers)} sub={`${t.thumbsUp} 👍 · ${t.thumbsDown} 👎`} />
            <Tile label="Grounding failures" value={pct(t.groundingFailRate)} sub={`${pct(t.uncheckedRate)} not checked (timeout)`} color={tone(t.groundingFailRate, 0.1, 0.25)} />
            <Tile label="👎 rate (of votes)" value={pct(t.thumbsDownRate)} sub={`${t.thumbsUp + t.thumbsDown} votes`} color={tone(t.thumbsDownRate, 0.2, 0.4)} />
            <Tile label={'"I don\'t know" rate'} value={pct(t.idkRate)} color={tone(t.idkRate, 0.15, 0.3)} />
            <Tile label="Latency p50 / p95" value={secs(t.p50LatencyMs)} sub={`p95 ${secs(t.p95LatencyMs)}`} color={tone(t.p95LatencyMs, 15000, 30000)} />
            <Tile label="Tokens per answer" value={num(t.avgTokens)} sub="all model calls, incl. grounding" />
            <Tile label="Top retrieval score" value={t.avgTopScore === null ? "—" : t.avgTopScore.toFixed(3)} sub="average of the best chunk" />
            <Tile label="Judge: faithful" value={pct(t.faithfulRate)} sub={`${t.judged} judged · answered ${pct(t.answeredRate)}`} color={t.faithfulRate === null ? "gray" : t.faithfulRate < 0.8 ? "red" : t.faithfulRate < 0.9 ? "amber" : "green"} />
          </Grid>

          <Table.Root size="1" variant="surface">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Day</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Answers</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Grounding fail</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">👎 rate</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">{"I don't know"}</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">p50</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">p95</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Tokens</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Top score</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Faithful</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data!.days.map((d) => (
                <Table.Row key={d.day}>
                  <Table.RowHeaderCell>{d.day}</Table.RowHeaderCell>
                  <Table.Cell justify="end">{d.answers}</Table.Cell>
                  <Table.Cell justify="end"><Badge color={tone(d.groundingFailRate, 0.1, 0.25)} variant="soft">{pct(d.groundingFailRate)}</Badge></Table.Cell>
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
        </ScrollArea>
      )}
    </Card>
  );
}
