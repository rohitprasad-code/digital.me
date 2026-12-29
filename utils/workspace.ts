import fs from "fs";
import path from "path";
import { z } from "zod";

/**
 * Everything that makes this twin someone's own lives in one gitignored
 * folder: the profile, the answer modes, the MCP servers, links and dropped
 * files. Code reads it at runtime, so a new owner only edits Settings.
 */
export function workspaceDir(): string {
  return process.env.WORKSPACE_DIR || path.join(process.cwd(), "workspace");
}

export const workspacePath = (...parts: string[]) => path.join(workspaceDir(), ...parts);
export const knowledgeDir = () => workspacePath("knowledge");
export const linksDir = () => workspacePath("knowledge", "links");

// ---- Profile -------------------------------------------------------------

export const ProfileSchema = z
  .object({
    profile: z
      .object({
        name: z.string().trim().min(1, "profile.name is required"),
      })
      .passthrough(),
  })
  .passthrough();

export type Profile = z.infer<typeof ProfileSchema> & Record<string, unknown>;

const EMPTY_PROFILE: Profile = {
  profile: { name: "Your Name", role: "", location: "", bio: "" },
  experience: [],
  projects: [],
  skills: [],
};

// ---- Modes ---------------------------------------------------------------

export const ModeSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "id: lowercase letters, numbers and dashes"),
  label: z.string().trim().min(1).max(40),
  description: z.string().trim().max(200).default(""),
  audience: z.string().trim().min(1).max(500),
  length: z.string().trim().min(1).max(500),
  tone: z.string().trim().min(1).max(500),
  /** Example questions offered in an empty chat. Left out: the built-in ones. */
  starters: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
});
export type Mode = z.infer<typeof ModeSchema>;

export const ModesFileSchema = z
  .object({
    /** Extra rules added to every mode's system prompt. */
    instructions: z.string().max(4000).default(""),
    modes: z.array(ModeSchema).min(1),
  })
  .refine((f) => f.modes.some((m) => m.id === "default"), { message: 'A mode with id "default" is required' })
  .refine((f) => new Set(f.modes.map((m) => m.id)).size === f.modes.length, { message: "Mode ids must be unique" });
export type ModesFile = z.infer<typeof ModesFileSchema>;

/** Example questions per built-in mode; other modes use the default ones. */
const DEFAULT_STARTERS: Record<string, string[]> = {
  default: ["What are you working on right now?", "What do you do for a living?", "What do you do outside work?"],
  recruiter: ["What's your current role?", "Which project are you most proud of?", "What's your tech stack?"],
  social: ["What do you do for fun?", "What are you building these days?", "Tell me something surprising about you"],
};

export const startersFor = (mode: Pick<Mode, "id" | "starters">): string[] =>
  mode.starters ?? DEFAULT_STARTERS[mode.id] ?? DEFAULT_STARTERS.default;

export const DEFAULT_MODES: ModesFile = {
  instructions: "",
  modes: [
    {
      id: "default",
      label: "Auto",
      description: "Balanced answers for anyone.",
      audience: "Anyone curious about me: visitors to my website, recruiters, friends.",
      length:
        "Answer in 1–3 sentences. People read this in a small chat window and can ask follow-ups, so lead with the answer itself.",
      tone: "Friendly and direct, like answering a question in person.",
    },
    {
      id: "recruiter",
      label: "Recruiter",
      description: "Professional, tied to experience and projects.",
      audience: "A recruiter or hiring manager deciding whether to talk to me.",
      length:
        "Answer in 2–4 sentences. Lead with the most relevant role or project and one concrete result from the <profile>, because that's what a recruiter scans for.",
      tone: "Confident and professional, like a candidate in an interview. Mention hobbies only if asked, and briefly.",
    },
    {
      id: "social",
      label: "Friend",
      description: "Casual, personality first.",
      audience: "A friend, or someone curious about my life outside work.",
      length: "Answer in 1–2 sentences, like a text message.",
      tone: "Casual and warm. Lead with interests and side projects; skip resume details unless asked. Humour is welcome; invented anecdotes are not.",
    },
  ],
};

// ---- MCP -----------------------------------------------------------------

export const McpFileSchema = z
  .object({
    mcpServers: z
      .record(
        z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,40}$/, "server name: letters, numbers, _ and -"),
        z
          .object({
            command: z.string().optional(),
            args: z.array(z.string()).optional(),
            env: z.record(z.string(), z.string()).optional(),
            passEnv: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "passEnv: variable names only")).optional(),
            inheritEnv: z.boolean().optional(),
            url: z.string().url().optional(),
            disabled: z.boolean().optional(),
          })
          .passthrough()
          .refine((s) => !!s.command || !!s.url, { message: "each server needs a command or a url" }),
      )
      .default({}),
  })
  .passthrough();
export type McpFile = z.infer<typeof McpFileSchema>;

// ---- Links ---------------------------------------------------------------

export interface LinkEntry {
  id: string;
  url: string;
  title: string;
  file: string;
  addedAt: string;
  fetchedAt?: string;
  status: "ok" | "error";
  error?: string;
  bytes?: number;
}

// ---- Reading and writing -------------------------------------------------

const cache = new Map<string, { mtimeMs: number; value: unknown }>();

function readJsonFile<T>(file: string): T | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return undefined;
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit.value as T;
  const value = JSON.parse(fs.readFileSync(file, "utf8")) as T;
  cache.set(file, { mtimeMs: stat.mtimeMs, value });
  return value;
}

export function writeJsonFile(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(tmp, file);
  cache.delete(file);
}

/** Reads a workspace file; when it doesn't exist yet, writes the seed first. */
function readOrSeed<T>(name: string, seed: () => T): T {
  const file = workspacePath(name);
  const existing = readJsonFile<T>(file);
  if (existing !== undefined) return existing;
  const value = seed();
  try {
    writeJsonFile(file, value);
  } catch {
    // A read-only deploy still works with the seed in memory.
  }
  return value;
}

/** Where the older repo files and their examples live; tests point it at a folder without them. */
function seedRoot(): string {
  return process.env.WORKSPACE_SEED_ROOT || process.cwd();
}

function readRepoJson<T>(relative: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(seedRoot(), relative), "utf8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * Older installs kept these files in the repo; when present they become the first workspace values.
 * A fresh clone has only the neutral example file, so it starts as a blank twin.
 */
function legacy<T>(relative: string, example: string): T | undefined {
  return readRepoJson<T>(relative) ?? readRepoJson<T>(example);
}

export function getProfile(): Profile {
  return readOrSeed<Profile>("profile.json", () => legacy<Profile>("public/codes/me.json", "public/codes/me.example.json") ?? EMPTY_PROFILE);
}

export function saveProfile(value: unknown): Profile {
  const parsed = ProfileSchema.parse(value) as Profile;
  writeJsonFile(workspacePath("profile.json"), parsed);
  return parsed;
}

export function getModesFile(): ModesFile {
  const raw = readOrSeed<ModesFile>("modes.json", () => DEFAULT_MODES);
  const parsed = ModesFileSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_MODES;
}

export function saveModesFile(value: unknown): ModesFile {
  const parsed = ModesFileSchema.parse(value);
  writeJsonFile(workspacePath("modes.json"), parsed);
  return parsed;
}

export function getMcpFile(): McpFile {
  return readOrSeed<McpFile>("mcp.json", () => legacy<McpFile>("mcp_config.json", "mcp_config.example.json") ?? { mcpServers: {} });
}

/** Servers that are switched on; `disabled: true` keeps a server's settings without starting it. */
export function enabledMcpServers(): McpFile["mcpServers"] {
  const all = getMcpFile().mcpServers ?? {};
  return Object.fromEntries(Object.entries(all).filter(([, s]) => !s.disabled));
}

export function saveMcpFile(value: unknown): McpFile {
  const parsed = McpFileSchema.parse(value);
  writeJsonFile(workspacePath("mcp.json"), parsed);
  return parsed;
}

export function getLinks(): LinkEntry[] {
  return readJsonFile<LinkEntry[]>(workspacePath("links.json")) ?? [];
}

export function saveLinks(links: LinkEntry[]) {
  writeJsonFile(workspacePath("links.json"), links);
}

/** Resolves a name inside the knowledge folder, refusing anything that escapes it. */
export function safeKnowledgePath(relative: string): string {
  const base = path.resolve(knowledgeDir());
  const full = path.resolve(base, relative);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error("Path is outside the knowledge folder");
  return full;
}

// ---- Privacy ---------------------------------------------------------------

/**
 * Facts that must never appear in an answer to anyone but the owner: a home
 * address, a private phone number, names of people who asked not to be
 * mentioned. The profile's email and phone are always included.
 */
export interface PrivacyFile {
  blocklist: string[];
}

export function getPrivacyFile(): PrivacyFile {
  const file = readJsonFile<Partial<PrivacyFile>>(workspacePath("privacy.json"));
  const list = Array.isArray(file?.blocklist) ? file.blocklist : [];
  return { blocklist: list.filter((s): s is string => typeof s === "string" && s.trim().length >= 3) };
}
