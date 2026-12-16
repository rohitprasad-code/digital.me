"use client";

import { useEffect, useState } from "react";
import { Button, Flex, Text, TextArea, TextField } from "@radix-ui/themes";
import { adminRequest } from "../admin_fetch";
import { refreshModes } from "../useModes";
import { Field, Status, readError } from "./shared";

/** The owner's profile: everything the twin may say about them without retrieval. */
export function ProfileSettings() {
  const [json, setJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const res = await adminRequest("/api/settings/profile");
      if (!res.ok) return setError(await readError(res));
      const data = await res.json();
      setJson(JSON.stringify(data.profile, null, 2));
    })();
  }, []);

  let parsed: Record<string, unknown> | null = null;
  let parseError: string | null = null;
  try {
    parsed = json ? JSON.parse(json) : null;
  } catch (e) {
    parseError = e instanceof Error ? e.message : "Invalid JSON";
  }
  const profile = (parsed?.profile ?? {}) as Record<string, unknown>;

  const setField = (key: string, value: string) => {
    if (!parsed) return;
    setJson(JSON.stringify({ ...parsed, profile: { ...profile, [key]: value } }, null, 2));
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(null);
    const res = await adminRequest("/api/settings/profile", { method: "PUT", json: { profile: parsed } });
    setBusy(false);
    if (!res.ok) return setError(await readError(res));
    setSaved("Profile saved. New answers use it right away.");
    refreshModes();
  };

  return (
    <Flex direction="column" gap="4">
      <Text size="2" color="gray">
        The twin answers as this person. Everything here goes into the system prompt except <code>email</code> and{" "}
        <code>phone</code>, which are never shown to the model.
      </Text>
      <Flex gap="3" wrap="wrap">
        <Field label="Name">
          <TextField.Root value={String(profile.name ?? "")} onChange={(e) => setField("name", e.target.value)} disabled={!parsed} />
        </Field>
        <Field label="Role">
          <TextField.Root value={String(profile.role ?? "")} onChange={(e) => setField("role", e.target.value)} disabled={!parsed} />
        </Field>
        <Field label="Location">
          <TextField.Root value={String(profile.location ?? "")} onChange={(e) => setField("location", e.target.value)} disabled={!parsed} />
        </Field>
      </Flex>
      <Field label="Full profile (JSON)" hint="Experience, projects, skills, links: any structure works. Only profile.name is required.">
        <TextArea
          value={json}
          onChange={(e) => setJson(e.target.value)}
          rows={18}
          style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
          color={parseError ? "red" : undefined}
        />
      </Field>
      {parseError && <Text size="1" color="red">JSON: {parseError}</Text>}
      <Flex gap="3" align="center">
        <Button onClick={save} disabled={busy || !!parseError || !parsed}>
          {busy ? "Saving…" : "Save profile"}
        </Button>
        <Status error={error} saved={saved} />
      </Flex>
    </Flex>
  );
}
