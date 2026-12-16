"use client";

import { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, Flex, IconButton, Table, Text, TextField } from "@radix-ui/themes";
import { ReloadIcon, TrashIcon, UploadIcon } from "@radix-ui/react-icons";
import { adminRequest } from "../admin_fetch";
import { Status, formatBytes, readError } from "./shared";

interface KnowledgeFile {
  name: string;
  bytes: number;
  updatedAt: string;
}

interface Link {
  id: string;
  url: string;
  title: string;
  status: "ok" | "error";
  error?: string;
  fetchedAt?: string;
  bytes?: number;
}

/** Files dropped here and pages fetched from links become searchable memory. */
export function KnowledgeSettings() {
  const [files, setFiles] = useState<KnowledgeFile[]>([]);
  const [supported, setSupported] = useState<string[]>([]);
  const [links, setLinks] = useState<Link[]>([]);
  const [url, setUrl] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    (async () => {
      const [f, l] = await Promise.all([adminRequest("/api/settings/knowledge"), adminRequest("/api/settings/links")]);
      if (!f.ok) return setError(await readError(f));
      const fd = await f.json();
      setFiles(fd.files ?? []);
      setSupported(fd.supported ?? []);
      if (l.ok) setLinks((await l.json()).links ?? []);
    })();
  }, []);

  const upload = async (list: FileList | File[]) => {
    const chosen = Array.from(list);
    if (!chosen.length) return;
    const form = new FormData();
    chosen.forEach((f) => form.append("files", f));
    setBusy("upload");
    setError(null);
    setSaved(null);
    const res = await adminRequest("/api/settings/knowledge", { method: "POST", form });
    setBusy(null);
    if (!res.ok) return setError(await readError(res));
    const data = await res.json();
    setFiles(data.files ?? []);
    const failed = (data.results ?? []).filter((r: { ok: boolean }) => !r.ok);
    if (failed.length) setError(failed.map((r: { name: string; error: string }) => `${r.name}: ${r.error}`).join("; "));
    const ok = (data.results ?? []).length - failed.length;
    if (ok) setSaved(`${ok} file${ok === 1 ? "" : "s"} added to memory.`);
  };

  const removeFile = async (name: string) => {
    if (!window.confirm(`Remove ${name} and everything learned from it?`)) return;
    setBusy(name);
    const res = await adminRequest(`/api/settings/knowledge?name=${encodeURIComponent(name)}`, { method: "DELETE" });
    setBusy(null);
    if (!res.ok) return setError(await readError(res));
    const data = await res.json();
    setFiles(data.files ?? []);
    setSaved(`Removed ${name} (${data.removedChunks} chunks).`);
  };

  const addLink = async (target = url) => {
    if (!target.trim()) return;
    setBusy(target);
    setError(null);
    setSaved(null);
    const res = await adminRequest("/api/settings/links", { method: "POST", json: { url: target } });
    setBusy(null);
    const data = await res.json().catch(() => ({}));
    if (data.links) setLinks(data.links);
    if (!res.ok) return setError(data.link?.error ?? data.error ?? `HTTP ${res.status}`);
    setUrl("");
    setSaved(`Fetched “${data.link.title}”.`);
  };

  const removeLink = async (link: Link) => {
    if (!window.confirm(`Remove ${link.url} and everything learned from it?`)) return;
    const res = await adminRequest(`/api/settings/links?id=${encodeURIComponent(link.id)}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (data.links) setLinks(data.links);
  };

  return (
    <Flex direction="column" gap="4">
      <Card
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
        style={{
          cursor: "pointer",
          border: `2px dashed ${dragging ? "var(--accent-9)" : "var(--gray-a6)"}`,
          background: dragging ? "var(--accent-a3)" : undefined,
          textAlign: "center",
          padding: 32,
        }}
      >
        <Flex direction="column" align="center" gap="2">
          <UploadIcon width={24} height={24} />
          <Text weight="bold">{busy === "upload" ? "Adding files…" : "Drop files here, or click to choose"}</Text>
          <Text size="1" color="gray">
            Resumes, notes, exports. Supported: {supported.join(" ")}. Up to 20 MB each.
          </Text>
        </Flex>
        <input
          ref={input}
          type="file"
          multiple
          accept={supported.join(",")}
          style={{ display: "none" }}
          onChange={(e) => {
            if (e.target.files) void upload(e.target.files);
            e.target.value = "";
          }}
        />
      </Card>

      <Status error={error} saved={saved} />

      {files.length > 0 && (
        <Table.Root variant="surface" size="1">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>File</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Size</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Added</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {files.map((f) => (
              <Table.Row key={f.name}>
                <Table.Cell>{f.name}</Table.Cell>
                <Table.Cell>{formatBytes(f.bytes)}</Table.Cell>
                <Table.Cell>{new Date(f.updatedAt).toLocaleString()}</Table.Cell>
                <Table.Cell>
                  <IconButton size="1" variant="ghost" color="red" disabled={busy === f.name} onClick={() => removeFile(f.name)} aria-label={`Remove ${f.name}`}>
                    <TrashIcon />
                  </IconButton>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      )}

      <Flex direction="column" gap="2">
        <Text weight="bold">Links</Text>
        <Text size="1" color="gray">
          A blog post, a README, an llms.txt file: the page is fetched, turned into text and added to memory. Use ↻ to fetch it again after it changes.
        </Text>
        <Flex gap="2">
          <TextField.Root
            style={{ flex: 1 }}
            placeholder="https://example.com/llms.txt"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addLink()}
          />
          <Button onClick={() => addLink()} disabled={!url.trim() || busy === url}>
            {busy === url ? "Fetching…" : "Add link"}
          </Button>
        </Flex>
        {links.map((l) => (
          <Flex key={l.id} align="center" gap="2" style={{ borderTop: "1px solid var(--gray-a4)", paddingTop: 6 }}>
            <Badge color={l.status === "ok" ? "green" : "red"}>{l.status === "ok" ? "added" : "failed"}</Badge>
            <Flex direction="column" style={{ flex: 1, minWidth: 0 }}>
              <Text size="2" truncate>
                {l.title}
              </Text>
              <Text size="1" color={l.status === "ok" ? "gray" : "red"} truncate>
                {l.status === "ok" ? `${l.url} · ${formatBytes(l.bytes)}` : `${l.url} · ${l.error}`}
              </Text>
            </Flex>
            <IconButton size="1" variant="ghost" onClick={() => addLink(l.url)} disabled={busy === l.url} aria-label="Fetch again">
              <ReloadIcon />
            </IconButton>
            <IconButton size="1" variant="ghost" color="red" onClick={() => removeLink(l)} aria-label="Remove link">
              <TrashIcon />
            </IconButton>
          </Flex>
        ))}
      </Flex>
    </Flex>
  );
}
