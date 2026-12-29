"use client";

import { useEffect, useState } from "react";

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
