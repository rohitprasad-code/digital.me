import type { McpFile } from "./workspace";

/** What the browser sees instead of a stored secret. Sending it back keeps the stored value. */
export const MASK = "••••••••";

type Servers = McpFile["mcpServers"];
const SECRET_MAPS = ["env", "headers"] as const;

function mapValues(obj: unknown, fn: (key: string, value: string) => string): Record<string, string> | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  return Object.fromEntries(Object.entries(obj as Record<string, string>).map(([k, v]) => [k, fn(k, String(v))]));
}

/** Replaces env and header values with the mask. Keys stay visible so the owner knows what is set. */
export function maskServers(servers: Servers): Servers {
  return Object.fromEntries(
    Object.entries(servers).map(([name, s]) => {
      const copy: Record<string, unknown> = { ...s };
      for (const field of SECRET_MAPS) {
        const masked = mapValues(copy[field], (_k, v) => (v ? MASK : ""));
        if (masked) copy[field] = masked;
      }
      return [name, copy];
    }),
  ) as Servers;
}

/** Puts stored values back wherever the incoming config still holds the mask. */
export function unmaskServers(incoming: Servers, stored: Servers): Servers {
  return Object.fromEntries(
    Object.entries(incoming).map(([name, s]) => {
      const copy: Record<string, unknown> = { ...s };
      const old = (stored[name] ?? {}) as Record<string, unknown>;
      for (const field of SECRET_MAPS) {
        const oldMap = (old[field] ?? {}) as Record<string, string>;
        const restored = mapValues(copy[field], (k, v) => (v === MASK ? (oldMap[k] ?? "") : v));
        if (restored) copy[field] = restored;
      }
      return [name, copy];
    }),
  ) as Servers;
}
