"use client";

import { SegmentedControl, Flex, Text } from "@radix-ui/themes";
import { useModes } from "./useModes";

/** A mode id from the owner's settings ("default" always exists). */
export type Mode = string;

interface ContextSelectorProps {
  mode: Mode;
  setMode: (mode: Mode) => void;
  compact?: boolean;
}

export function ContextSelector({ mode, setMode, compact = false }: ContextSelectorProps) {
  const { modes } = useModes();
  const current = modes.find((m) => m.id === mode) ?? modes[0];
  const control = (
    <SegmentedControl.Root value={current.id} onValueChange={(val) => setMode(val)} size="2">
      {modes.map((m) => (
        <SegmentedControl.Item key={m.id} value={m.id} title={m.description}>
          {m.label}
        </SegmentedControl.Item>
      ))}
    </SegmentedControl.Root>
  );

  if (compact) return control;

  return (
    <Flex direction="column" gap="2">
      <Text size="2" weight="bold" color="gray">
        Context Router
      </Text>
      {control}
      {current.description && (
        <Text size="1" color="gray">
          {current.description}
        </Text>
      )}
    </Flex>
  );
}
