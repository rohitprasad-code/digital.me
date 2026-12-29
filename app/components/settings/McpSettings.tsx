"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, Flex, IconButton, SegmentedControl, Switch, Text, TextArea, TextField } from "@radix-ui/themes";
import { PlusIcon, TrashIcon } from "@radix-ui/react-icons";
import { adminRequest, viewerHeaders } from "../admin_fetch";
import { Field, Status, readError } from "./shared";

type Server = Record<string, unknown> & {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  disabled?: boolean;
};

interface Row {
  key: string;
  name: string;
  server: Server;
  advanced: string;
  advancedError?: string;
}

const COMMON = ["command", "args", "env", "url", "disabled"];

function toRow(name: string, server: Server, i: number): Row {
  const rest = Object.fromEntries(Object.entries(server).filter(([k]) => !COMMON.includes(k)));
  return { key: `${name}-${i}`, name, server, advanced: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "" };
}

/** MCP servers the twin can call as tools and sync from. */
export function McpSettings() {
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStatus = async () => {
    try {
      const res = await fetch("/api/mcp", { headers: viewerHeaders() });
      const data = await res.json();
      setStatus(Object.fromEntries((data.servers ?? []).map((s: { name: string; status: string }) => [s.name, s.status])));
    } catch {
      setStatus({});
    }
  };

  useEffect(() => {
    (async () => {
      const res = await adminRequest("/api/settings/mcp");
      if (!res.ok) return setError(await readError(res));
      const data = await res.json();
      setRows(Object.entries((data.mcpServers ?? {}) as Record<string, Server>).map(([n, s], i) => toRow(n, s, i)));
      void loadStatus();
    })();
  }, []);

  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const patchServer = (i: number, p: Partial<Server>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, server: { ...r.server, ...p } } : r)));

  const add = () =>
    setRows((rs) => [...rs, { key: `new-${Date.now()}`, name: `server-${rs.length + 1}`, server: { command: "npx", args: [] }, advanced: "" }]);

  const save = async () => {
    setError(null);
    setSaved(null);
    const mcpServers: Record<string, Server> = {};
    for (const r of rows) {
      let extra: Record<string, unknown> = {};
      if (r.advanced.trim()) {
        try {
          extra = JSON.parse(r.advanced);
        } catch {
          return setError(`${r.name}: advanced settings are not valid JSON`);
        }
      }
      if (mcpServers[r.name]) return setError(`Two servers are named "${r.name}"`);
      const s = r.server;
      const clean: Server = { ...extra };
      if (s.url) clean.url = s.url;
      else {
        clean.command = s.command;
        clean.args = (s.args ?? []).filter((a) => a.trim() !== "");
      }
      const env = Object.fromEntries(Object.entries(s.env ?? {}).filter(([k]) => k.trim()));
      if (Object.keys(env).length) clean.env = env;
      if (s.disabled) clean.disabled = true;
      mcpServers[r.name] = clean;
    }
    setBusy(true);
    const res = await adminRequest("/api/settings/mcp", { method: "PUT", json: { mcpServers } });
    if (!res.ok) {
      setBusy(false);
      return setError(await readError(res));
    }
    setSaved("Saved. Reconnecting servers…");
    await loadStatus();
    setBusy(false);
    setSaved("Saved and reconnected.");
  };

  return (
    <Flex direction="column" gap="4">
      <Text size="2" color="gray">
        Each server runs as a command (stdio) or is reached at a URL. Secret values are hidden here; leave a hidden value as it is to keep it.
      </Text>
      <Flex justify="end">
        <Button variant="soft" onClick={add}>
          <PlusIcon /> Add server
        </Button>
      </Flex>

      {rows.map((r, i) => {
        const transport = r.server.url !== undefined ? "url" : "command";
        const envRows = Object.entries(r.server.env ?? {});
        const st = status[r.name];
        return (
          <Card key={r.key}>
            <Flex direction="column" gap="3">
              <Flex gap="3" align="end" wrap="wrap">
                <Field label="Name">
                  <TextField.Root value={r.name} onChange={(e) => patch(i, { name: e.target.value.replace(/[^a-zA-Z0-9_-]/g, "") })} />
                </Field>
                <Flex align="center" gap="2" pb="1">
                  <Switch checked={!r.server.disabled} onCheckedChange={(on) => patchServer(i, { disabled: !on })} />
                  <Text size="2">{r.server.disabled ? "Off" : "On"}</Text>
                </Flex>
                {!r.server.disabled && st && <Badge color={st === "Online" ? "green" : "red"}>{st}</Badge>}
                <IconButton ml="auto" variant="soft" color="red" aria-label="Delete server" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  <TrashIcon />
                </IconButton>
              </Flex>

              <SegmentedControl.Root
                value={transport}
                onValueChange={(v) => patchServer(i, v === "url" ? { url: r.server.url ?? "https://", command: undefined } : { url: undefined, command: r.server.command ?? "npx" })}
                size="1"
                style={{ width: 220 }}
              >
                <SegmentedControl.Item value="command">Command</SegmentedControl.Item>
                <SegmentedControl.Item value="url">URL</SegmentedControl.Item>
              </SegmentedControl.Root>

              {transport === "url" ? (
                <Field label="URL">
                  <TextField.Root value={r.server.url ?? ""} onChange={(e) => patchServer(i, { url: e.target.value })} />
                </Field>
              ) : (
                <>
                  <Field label="Command">
                    <TextField.Root value={r.server.command ?? ""} onChange={(e) => patchServer(i, { command: e.target.value })} placeholder="npx" />
                  </Field>
                  <Field label="Arguments" hint="One per line.">
                    <TextArea
                      value={(r.server.args ?? []).join("\n")}
                      onChange={(e) => patchServer(i, { args: e.target.value.split("\n") })}
                      rows={3}
                      style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
                    />
                  </Field>
                </>
              )}

              <Field label="Environment variables" hint="API keys and tokens for this server.">
                <Flex direction="column" gap="2">
                  {envRows.map(([k, v], j) => (
                    <Flex key={j} gap="2">
                      <TextField.Root
                        style={{ flex: 1 }}
                        value={k}
                        placeholder="NAME"
                        onChange={(e) => {
                          const next = envRows.map(([kk, vv], jj) => (jj === j ? [e.target.value, vv] : [kk, vv]));
                          patchServer(i, { env: Object.fromEntries(next) });
                        }}
                      />
                      <TextField.Root
                        style={{ flex: 2 }}
                        value={v}
                        type="password"
                        placeholder="value"
                        onChange={(e) => patchServer(i, { env: { ...r.server.env, [k]: e.target.value } })}
                      />
                      <IconButton
                        variant="ghost"
                        color="red"
                        aria-label="Remove variable"
                        onClick={() => patchServer(i, { env: Object.fromEntries(envRows.filter((_, jj) => jj !== j)) })}
                      >
                        <TrashIcon />
                      </IconButton>
                    </Flex>
                  ))}
                  <Button size="1" variant="ghost" style={{ alignSelf: "start" }} onClick={() => patchServer(i, { env: { ...r.server.env, "": "" } })}>
                    <PlusIcon /> Add variable
                  </Button>
                </Flex>
              </Field>

              <Field label="Advanced (JSON)" hint="Optional: allowedTools, toolOverrides, ingest tasks and other settings.">
                <TextArea
                  value={r.advanced}
                  onChange={(e) => patch(i, { advanced: e.target.value })}
                  rows={r.advanced ? 6 : 2}
                  style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
                />
              </Field>
            </Flex>
          </Card>
        );
      })}

      <Flex gap="3" align="center">
        <Button onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save and reconnect"}
        </Button>
        <Status error={error} saved={saved} />
      </Flex>
    </Flex>
  );
}
