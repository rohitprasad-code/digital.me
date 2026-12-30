"use client";

import { useState, useEffect } from "react";
import { Badge, Button, Card, Code, Flex, Heading, Select, Text, TextArea, TextField } from "@radix-ui/themes";
import { MagnifyingGlassIcon, PlayIcon, ReloadIcon } from "@radix-ui/react-icons";
import { adminJson, adminRequest, errorText } from "./admin_fetch";
import { Empty, Panel, Problem } from "./Panel";

interface McpPropertySchema {
  type?: string;
  description?: string;
}

interface McpTool {
  name: string;
  description: string;
  parameters: {
    type: string;
    properties?: Record<string, McpPropertySchema>;
    required?: string[];
  };
}

interface McpInfo {
  tools: McpTool[];
  servers: { name: string; status: string }[];
  error?: string;
}

const savedArgsKey = (tool: string) => `mcp_args_${tool}`;

function getArgsPlaceholder(tool: McpTool) {
  const props = tool.parameters?.properties || {};
  const placeholder: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    const val = value as Record<string, unknown>;
    if (val.type === "string") placeholder[key] = "";
    else if (val.type === "number" || val.type === "integer") placeholder[key] = 0;
    else if (val.type === "boolean") placeholder[key] = false;
    else if (val.type === "array") placeholder[key] = [];
    else placeholder[key] = {};
  }
  return JSON.stringify(placeholder, null, 2);
}

const argsFor = (tool: McpTool) => localStorage.getItem(savedArgsKey(tool.name)) || getArgsPlaceholder(tool);

/** The connected servers and their tools, with a form to run one by hand. */
export function McpTestPanel() {
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState("");
  const [args, setArgs] = useState("{}");
  const [argsError, setArgsError] = useState("");
  const [output, setOutput] = useState<{ ok: boolean; text: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let alive = true;
    adminJson<McpInfo>("/api/mcp")
      .then((found) => {
        if (!alive) return;
        setInfo(found);
        setError("");
      })
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, [reload]);

  const refresh = () => {
    setInfo(null);
    setReload((n) => n + 1);
  };

  const pick = (tool: McpTool) => {
    setSelected(tool.name);
    setArgs(argsFor(tool));
    setArgsError("");
    setOutput(null);
  };

  const run = async (tool: McpTool) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(args);
    } catch {
      return setArgsError("This isn't valid JSON.");
    }
    setRunning(true);
    setOutput(null);
    try {
      const res = await adminRequest("/api/mcp", { json: { toolName: tool.name, arguments: parsed } });
      const body = await res.json();
      setOutput({ ok: res.ok && !(body && typeof body === "object" && "error" in body), text: JSON.stringify(body, null, 2) });
    } catch (err) {
      setOutput({ ok: false, text: errorText(err) });
    } finally {
      setRunning(false);
    }
  };

  const tools = info?.tools ?? [];
  const words = search.trim().toLowerCase();
  const found = tools.filter((t) => `${t.name} ${t.description ?? ""}`.toLowerCase().includes(words));
  const tool = tools.find((t) => t.name === selected);

  return (
    <Panel
      title="Tools"
      about="What the twin can call for live data. Run one yourself to see what it returns."
      actions={
        <Button size="2" variant="soft" color="gray" onClick={refresh} disabled={!info && !error}>
          <ReloadIcon /> Refresh
        </Button>
      }
    >
      {error && <Problem>Couldn&apos;t load the tools: {error}</Problem>}
      {!info ? (
        !error && <Empty>Connecting to your servers…</Empty>
      ) : (
        <>
          <Flex gap="2" wrap="wrap" align="center" mb="4">
            {info.servers.map((server) => (
              <Badge key={server.name} size="2" radius="full" color={server.status === "Online" ? "green" : "red"}>
                {server.name}: {server.status.toLowerCase()}
              </Badge>
            ))}
            <Button asChild size="1" variant="ghost" ml="1">
              <a href="#settings">Manage servers</a>
            </Button>
          </Flex>

          {tools.length === 0 ? (
            <Empty>No tools yet. Add a server in Settings, under MCP servers.</Empty>
          ) : (
            <div className="tools">
              <div className="tools-list wide-only">
                <TextField.Root placeholder={`Search ${tools.length} tools`} aria-label="Search tools" value={search} onChange={(e) => setSearch(e.target.value)} mb="2">
                  <TextField.Slot>
                    <MagnifyingGlassIcon />
                  </TextField.Slot>
                </TextField.Root>
                {found.map((t) => (
                  <button key={t.name} type="button" onClick={() => pick(t)} aria-pressed={t.name === selected} title={t.description}>
                    {t.name}
                  </button>
                ))}
                {found.length === 0 && (
                  <Text size="2" color="gray" as="p" mt="2">
                    No matching tools.
                  </Text>
                )}
              </div>
              <div className="phone-only">
                <Select.Root
                  value={selected}
                  onValueChange={(name) => {
                    const next = tools.find((t) => t.name === name);
                    if (next) pick(next);
                  }}
                >
                  <Select.Trigger placeholder="Pick a tool" aria-label="Tool" className="full-width" />
                  <Select.Content>
                    {tools.map((t) => (
                      <Select.Item key={t.name} value={t.name}>
                        {t.name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </div>

              {tool ? (
                <Flex direction="column" gap="3" minWidth="0">
                  <div>
                    <Heading as="h3" size="3" className="wrap-text">
                      {tool.name}
                    </Heading>
                    <Text size="2" color="gray" as="p" mt="1" className="wrap-text">
                      {tool.description || "No description."}
                    </Text>
                  </div>
                  {Object.keys(tool.parameters?.properties ?? {}).length > 0 && (
                    <Card>
                      <Flex direction="column" gap="2">
                        {Object.entries(tool.parameters.properties ?? {}).map(([name, schema]) => (
                          <Text key={name} size="2" as="p" className="wrap-text">
                            <Code>{name}</Code>{" "}
                            <Text size="1" color="gray">
                              {schema.type || "any"}
                              {tool.parameters.required?.includes(name) ? ", required" : ""}
                              {schema.description ? `. ${schema.description}` : ""}
                            </Text>
                          </Text>
                        ))}
                      </Flex>
                    </Card>
                  )}
                  <Text as="label" size="2" weight="medium">
                    <Flex direction="column" gap="1">
                      Arguments (JSON)
                      <TextArea
                        className="code-field"
                        rows={5}
                        resize="vertical"
                        spellCheck={false}
                        value={args}
                        color={argsError ? "red" : undefined}
                        onChange={(e) => {
                          setArgs(e.target.value);
                          setArgsError("");
                          localStorage.setItem(savedArgsKey(tool.name), e.target.value);
                        }}
                      />
                    </Flex>
                  </Text>
                  {argsError && (
                    <Text size="1" color="red" role="alert">
                      {argsError}
                    </Text>
                  )}
                  <Flex>
                    <Button onClick={() => void run(tool)} loading={running}>
                      <PlayIcon /> Run tool
                    </Button>
                  </Flex>
                  {output && (
                    <pre className="tool-output" data-ok={output.ok} tabIndex={0} aria-label="Result">
                      {output.text}
                    </pre>
                  )}
                </Flex>
              ) : (
                <Empty>Pick a tool to see what it needs and run it.</Empty>
              )}
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
