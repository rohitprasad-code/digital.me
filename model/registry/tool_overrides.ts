/**
 * Third-party MCP servers ship their own tool descriptions and schemas, and
 * the model reads only those to choose a tool. mcp_config.json can override
 * them per tool ("toolOverrides"): a better description, limits and enums
 * merged into the input schema, and the fields to keep from the output.
 * TOOL_OVERRIDES=off uses the servers' originals (for before/after evals).
 */
export interface ToolOverride {
  description?: string;
  /** Merged into inputSchema.properties[name]. */
  properties?: Record<string, Record<string, unknown>>;
  /** Dot paths kept from each result item, e.g. "commit.message". */
  outputFields?: string[];
}

type Schema = { type?: string; properties?: Record<string, Record<string, unknown>>; required?: string[] };

export const overridesEnabled = () => process.env.TOOL_OVERRIDES !== "off";

export function applyOverride(
  tool: { description?: string; inputSchema?: Schema },
  override?: ToolOverride,
): { description: string; inputSchema: Schema } {
  const base: Schema = tool.inputSchema ?? { type: "object", properties: {} };
  if (!override || !overridesEnabled()) return { description: tool.description ?? "", inputSchema: base };
  const properties = { ...(base.properties ?? {}) };
  for (const [name, patch] of Object.entries(override.properties ?? {})) {
    properties[name] = { ...(properties[name] ?? {}), ...patch };
  }
  return { description: override.description ?? tool.description ?? "", inputSchema: { ...base, properties } };
}

/** Clamps numeric arguments to the schema's minimum/maximum. */
export function clampArgs(args: Record<string, unknown>, schema: Schema): Record<string, unknown> {
  const out = { ...args };
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    const v = out[key];
    if (typeof v !== "number") continue;
    if (typeof prop.minimum === "number" && v < prop.minimum) out[key] = prop.minimum;
    if (typeof prop.maximum === "number" && v > prop.maximum) out[key] = prop.maximum;
  }
  return out;
}

function pick(item: unknown, paths: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of paths) {
    let v: unknown = item;
    for (const k of path.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
    if (v !== undefined && v !== null && v !== "") out[path] = typeof v === "string" ? v.split("\n")[0] : v;
  }
  return out;
}

/** DuckDuckGo result links wrap the real URL in a redirect; keep the real one. */
const unwrapRedirects = (text: string) =>
  text.replace(/https:\/\/duckduckgo\.com\/l\/\?uddg=([^&"\s]+)[^"\s]*/g, (_, u: string) => decodeURIComponent(u));

export const MAX_TOOL_OUTPUT_CHARS = 4000;

/**
 * Makes one tool result compact: unwraps redirect links, keeps only
 * `fields` from each item of a JSON result, and caps the length.
 */
export function trimToolOutput(text: string, fields?: string[]): string {
  let out = unwrapRedirects(text);
  if (fields?.length && overridesEnabled()) {
    try {
      const data = JSON.parse(out);
      const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : null;
      if (items) {
        const kept = items.map((i: unknown) => pick(i, fields));
        out = JSON.stringify(Array.isArray(data) ? kept : { total_count: data.total_count, items: kept });
      }
    } catch {
      // Not JSON: leave the text as it is.
    }
  }
  return out.length > MAX_TOOL_OUTPUT_CHARS ? `${out.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…(truncated)` : out;
}
