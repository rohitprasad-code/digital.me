/**
 * Progress messages for the chat UI ("Searching my notes…"). Code deep in the
 * call stack (tools, the grounding check) reports a step with `status()`;
 * nothing happens when nobody is listening, so evals and the CLI are unaffected.
 */
import { AsyncLocalStorage } from "async_hooks";

type Listener = (text: string) => void;
const storage = new AsyncLocalStorage<Listener>();

export function withStatus<T>(listener: Listener, fn: () => Promise<T>): Promise<T> {
  let last = "";
  return storage.run((text) => {
    if (text === last) return;
    last = text;
    listener(text);
  }, fn);
}

export function status(text: string): void {
  storage.getStore()?.(text);
}

const SERVER_LABELS: Record<string, string> = {
  strava: "Checking Strava…",
  github: "Checking GitHub…",
  notes: "Reading my notes…",
  "presence-monitor": "Checking what I'm doing right now…",
};

/** The step text for a tool call. Names the app only, never the arguments. */
export function toolStatus(server: string): string {
  return SERVER_LABELS[server] ?? `Checking ${server.replace(/[-_]+/g, " ")}…`;
}
