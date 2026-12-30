"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, Dialog, Flex, IconButton, ScrollArea, Text, TextArea, TextField } from "@radix-ui/themes";
import { PlusIcon, TrashIcon } from "@radix-ui/react-icons";
import { adminRequest } from "../admin_fetch";
import { refreshModes } from "../useModes";
import { Field, Status, readError } from "./shared";

interface ModeForm {
  id: string;
  label: string;
  description: string;
  audience: string;
  length: string;
  tone: string;
  /** Absent: the built-in example questions. */
  starters?: string[];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);

/** Answer modes (who the twin is talking to, how long, what tone) and instructions shared by all of them. */
export function ModesSettings() {
  const [instructions, setInstructions] = useState("");
  const [modes, setModes] = useState<ModeForm[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const res = await adminRequest("/api/settings/modes?full=1");
      if (!res.ok) return setError(await readError(res));
      const data = await res.json();
      setInstructions(data.instructions ?? "");
      setModes(data.modes ?? []);
    })();
  }, []);

  const update = (i: number, patch: Partial<ModeForm>) => setModes((ms) => ms.map((m, j) => (j === i ? { ...m, ...patch } : m)));

  const add = () =>
    setModes((ms) => [
      ...ms,
      {
        id: `mode-${ms.length + 1}`,
        label: "New mode",
        description: "",
        audience: "Who is asking, and what they want to find out.",
        length: "Answer in 1–3 sentences.",
        tone: "Friendly and direct.",
      },
    ]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(null);
    const res = await adminRequest("/api/settings/modes", { method: "PUT", json: { instructions, modes: modes.map((m) => ({ ...m, starters: m.starters?.map((q) => q.trim()).filter(Boolean) })) } });
    setBusy(false);
    if (!res.ok) return setError(await readError(res));
    setSaved("Modes saved.");
    refreshModes();
  };

  const showPrompt = async (id: string) => {
    const res = await adminRequest(`/api/settings/modes?preview=${encodeURIComponent(id)}`);
    setPreview(res.ok ? (await res.json()).prompt : await readError(res));
  };

  return (
    <Flex direction="column" gap="4">
      <Field
        label="System prompt: instructions for every answer"
        hint="Added to every mode's system prompt, e.g. “Always answer in British English” or “Never discuss my salary.”"
      >
        <TextArea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={4} />
      </Field>

      <Flex justify="between" align="center">
        <Text weight="bold">Context modes</Text>
        <Button variant="soft" onClick={add}>
          <PlusIcon /> Add mode
        </Button>
      </Flex>

      {modes.map((m, i) => (
        <Card key={i}>
          <Flex direction="column" gap="3">
            <Flex gap="3" align="end" wrap="wrap">
              <Field label="Name">
                <TextField.Root
                  value={m.label}
                  onChange={(e) => update(i, m.id === "default" ? { label: e.target.value } : { label: e.target.value, id: slug(e.target.value) || m.id })}
                />
              </Field>
              <Field label="Id">
                <TextField.Root value={m.id} disabled={m.id === "default"} onChange={(e) => update(i, { id: slug(e.target.value) })} />
              </Field>
              {m.id === "default" && <Badge>Used when no mode is picked</Badge>}
              <Flex gap="2" ml="auto">
                <Button variant="ghost" onClick={() => showPrompt(m.id)}>
                  Preview prompt
                </Button>
                <IconButton
                  variant="soft"
                  color="red"
                  disabled={m.id === "default"}
                  onClick={() => setModes((ms) => ms.filter((_, j) => j !== i))}
                  aria-label="Delete mode"
                >
                  <TrashIcon />
                </IconButton>
              </Flex>
            </Flex>
            <Field label="Short description" hint="Shown when you point at the mode menu in the chat.">
              <TextField.Root value={m.description} onChange={(e) => update(i, { description: e.target.value })} />
            </Field>
            <Field label="Who you're talking to">
              <TextArea value={m.audience} onChange={(e) => update(i, { audience: e.target.value })} rows={2} />
            </Field>
            <Field label="Answer length">
              <TextArea value={m.length} onChange={(e) => update(i, { length: e.target.value })} rows={2} />
            </Field>
            <Field label="Tone">
              <TextArea value={m.tone} onChange={(e) => update(i, { tone: e.target.value })} rows={2} />
            </Field>
            <Field label="Example questions" hint="One per line, up to 6, shown as buttons in an empty chat. Leave empty for the built-in ones.">
              <TextArea
                value={(m.starters ?? []).join("\n")}
                onChange={(e) => update(i, { starters: e.target.value ? e.target.value.split("\n") : undefined })}
                rows={3}
              />
            </Field>
          </Flex>
        </Card>
      ))}

      <Flex gap="3" align="center">
        <Button onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save modes"}
        </Button>
        <Status error={error} saved={saved} />
      </Flex>
      <Text size="1" color="gray">
        Preview shows the saved version; save first to see your edits.
      </Text>

      <Dialog.Root open={preview !== null} onOpenChange={(o) => !o && setPreview(null)}>
        <Dialog.Content maxWidth="800px">
          <Dialog.Title>System prompt</Dialog.Title>
          <ScrollArea style={{ maxHeight: "60vh" }}>
            <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{preview}</pre>
          </ScrollArea>
        </Dialog.Content>
      </Dialog.Root>
    </Flex>
  );
}
