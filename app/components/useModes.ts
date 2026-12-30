"use client";

import { useEffect, useState } from "react";

/** A mode id from the owner's settings ("default" always exists). */
export type Mode = string;

export interface ModeOption {
  id: string;
  label: string;
  description: string;
  /** Example questions for an empty chat. */
  starters: string[];
}

const FALLBACK: ModeOption[] = [{ id: "default", label: "Auto", description: "", starters: [] }];
const listeners = new Set<() => void>();

/** Tells every mounted selector to reload, e.g. after modes are edited in Settings. */
export function refreshModes() {
  listeners.forEach((fn) => fn());
}

/** "Rohit Prasad" -> "RP", for the twin's avatar. */
export const initialsOf = (name: string) =>
  name.split(/\s+/).map((word) => word[0]).join("").slice(0, 2).toUpperCase() || "AI";

/** The owner's answer modes and name, from the workspace settings. */
export function useModes(): { modes: ModeOption[]; owner: string } {
  const [state, setState] = useState<{ modes: ModeOption[]; owner: string }>({ modes: FALLBACK, owner: "" });
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/settings/modes");
        const data = await res.json();
        if (alive && Array.isArray(data.modes) && data.modes.length) setState({ modes: data.modes, owner: data.owner ?? "" });
      } catch {
        // Keep the fallback; the chat still works with the default mode.
      }
    };
    void load();
    listeners.add(load);
    return () => {
      alive = false;
      listeners.delete(load);
    };
  }, []);
  return state;
}
