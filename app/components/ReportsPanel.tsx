"use client";

import { useEffect, useState } from "react";
import { Button, Select, Text } from "@radix-ui/themes";
import { CheckIcon, CopyIcon, UpdateIcon } from "@radix-ui/react-icons";
import ReactMarkdown from "react-markdown";
import { adminRequest, errorText } from "./admin_fetch";
import { Empty, Panel, Problem } from "./Panel";

interface Report {
  content: string;
  date: string;
  dates: string[];
}

/** null when no report was ever written. */
async function fetchReport(date?: string): Promise<Report | null> {
  const res = await adminRequest(`/api/report${date ? `?date=${date}` : ""}`);
  if (res.status === 404 && !date) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

const dayName = (date: string) => new Date(`${date}T00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/** The weekly reports, newest first, and the button that writes a new one. */
export function ReportsPanel() {
  const [report, setReport] = useState<Report | null | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    fetchReport()
      .then((found) => alive && setReport(found))
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, []);

  const open = async (date?: string) => {
    setError("");
    try {
      setReport(await fetchReport(date));
    } catch (err) {
      setError(errorText(err));
    }
  };

  const write = async () => {
    setWriting(true);
    setError("");
    try {
      const res = await adminRequest("/api/report", { method: "POST" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      await open();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWriting(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("The browser didn't allow copying.");
    }
  };

  return (
    <Panel
      title="Reports"
      about="A weekly summary of your activity, written from your connected apps."
      actions={
        <>
          {report && (
            <>
              <Select.Root value={report.date} onValueChange={(date) => void open(date)} disabled={writing}>
                <Select.Trigger aria-label="Report date" />
                <Select.Content>
                  {report.dates.map((date) => (
                    <Select.Item key={date} value={date}>
                      {dayName(date)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
              <Button variant="soft" color="gray" onClick={() => void copy(report.content)}>
                {copied ? <CheckIcon /> : <CopyIcon />} {copied ? "Copied" : "Copy"}
              </Button>
            </>
          )}
          <Button onClick={() => void write()} loading={writing}>
            <UpdateIcon /> Sync and write new
          </Button>
        </>
      }
    >
      {error && <Problem>{error}</Problem>}
      {writing && (
        <Text size="2" color="gray" as="p" mb="3" role="status">
          Syncing your apps, then writing the report. This can take a few minutes.
        </Text>
      )}
      {report ? (
        <article className="report-text">
          {/* Images are left out: loading one could send data to another site. */}
          <ReactMarkdown disallowedElements={["img"]}>{report.content}</ReactMarkdown>
        </article>
      ) : (
        !error && <Empty>{report === null ? "No reports yet. Write the first one with the button above." : "Loading…"}</Empty>
      )}
    </Panel>
  );
}
