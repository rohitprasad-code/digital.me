"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Dialog, Flex, Text, TextField } from "@radix-ui/themes";
import { registerSignIn, signIn } from "./admin_fetch";

/** Asks for the owner's token, from the header button or when a request is refused. */
export function SignInDialog({ onSignedIn }: { onSignedIn: () => void }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const answerRef = useRef<((signedIn: boolean) => void) | null>(null);

  useEffect(
    () =>
      registerSignIn(
        () =>
          new Promise((resolve) => {
            answerRef.current = resolve;
            setOpen(true);
          }),
      ),
    [],
  );

  const close = (signedIn: boolean) => {
    setOpen(false);
    setToken("");
    setError("");
    answerRef.current?.(signedIn);
    answerRef.current = null;
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (await signIn(token.trim())) {
        close(true);
        onSignedIn();
      } else setError("That token isn't right.");
    } catch {
      setError("Couldn't reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && close(false)}>
      <Dialog.Content maxWidth="400px">
        <Dialog.Title>Owner sign-in</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          For the person this twin belongs to. You don&apos;t need it to chat.
        </Dialog.Description>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Text as="label" size="2" weight="medium" htmlFor="owner-token">
            Admin token
          </Text>
          <TextField.Root
            id="owner-token"
            type="password"
            autoComplete="current-password"
            mt="1"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            aria-describedby="owner-token-hint"
          />
          <Text as="p" size="1" color={error ? "red" : "gray"} mt="1" id="owner-token-hint" role={error ? "alert" : undefined}>
            {error || "The ADMIN_TOKEN value from the server's settings."}
          </Text>
          <Flex gap="3" mt="4" justify="end">
            <Button type="button" variant="soft" color="gray" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!token.trim()} loading={busy}>
              Sign in
            </Button>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
