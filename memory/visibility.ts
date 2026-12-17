/**
 * Who may see which memory. Enforced where chunks are retrieved, never left
 * to the model: a prompt rule can be talked around, a chunk that was never
 * retrieved cannot leak.
 *
 *   public     anyone: career, projects, public repos, the resume
 *   recruiter  someone with the recruiter key: also notes from documents,
 *              approved facts, preferences, Strava totals
 *   private    the owner only: Strava activities (times, places), personal
 *              notes, presence and smart-home data, raw commit activity
 */

export type Visibility = "public" | "recruiter" | "private";
export type Viewer = "public" | "recruiter" | "owner";

export const VISIBILITIES: Visibility[] = ["public", "recruiter", "private"];
const RANK: Record<Visibility, number> = { public: 0, recruiter: 1, private: 2 };
const VIEWER_RANK: Record<Viewer, number> = { public: 0, recruiter: 1, owner: 2 };

export const isVisibility = (v: unknown): v is Visibility =>
  typeof v === "string" && (VISIBILITIES as string[]).includes(v);

const PUBLIC_TYPES = new Set([
  "profile", "experience", "education", "skills", "skill", "projects", "project", "certificate", "overview",
  "languages_spoken", "tools_and_platforms", "interests", "goals", "social_handles", "linkedin_profile",
  "github_repo", "github_profile",
]);

/**
 * The default for a chunk without an explicit `visibility`, from where it came
 * from. Anything not recognised is private: a new source stays hidden until
 * someone decides otherwise.
 */
export function defaultVisibility(meta: Record<string, unknown> = {}): Visibility {
  const source = String(meta.source ?? "").toLowerCase();
  const type = String(meta.type ?? "").toLowerCase();
  const category = String(meta.category ?? "").toLowerCase();

  if (category === "system") return "private";
  // Personal notes, live presence, the home, and raw activity data.
  if (/^mcp:(notes|presence|smart|home)/.test(source) || /presence|smart.?home/.test(source)) return "private";
  // Strava totals name activities ("Sinhagad Epic Trail 30KM"), and names can be places.
  if (type === "key_fact" && /strava/.test(source)) return "recruiter";
  if (type === "key_fact") return "public"; // counts and totals from public sources
  if (/strava/.test(source) || type.startsWith("strava")) return "private";
  if (type === "github_activity" || /^mcp:github:(commits|activity|events)/.test(source)) return "private";
  if (/^mcp:github:repos/.test(source)) return "public";
  if (PUBLIC_TYPES.has(type)) return "public";
  if (category === "conversational" || type === "preferences" || type === "note" || type === "document" || type === "link")
    return "recruiter";
  return "private";
}

/** The chunk's own `visibility` when it has a valid one, else the default for its source. */
export function visibilityOf(meta: Record<string, unknown> = {}): Visibility {
  return isVisibility(meta.visibility) ? meta.visibility : defaultVisibility(meta);
}

export function canSee(viewer: Viewer, visibility: Visibility): boolean {
  return VIEWER_RANK[viewer] >= RANK[visibility];
}

export function allowedVisibilities(viewer: Viewer): Visibility[] {
  return VISIBILITIES.filter((v) => canSee(viewer, v));
}

/**
 * Live MCP servers by what they expose. A server's own `visibility` in the
 * MCP settings wins; otherwise personal data sources are private.
 */
export function serverVisibility(name: string, config: Record<string, unknown> = {}): Visibility {
  if (isVisibility(config.visibility)) return config.visibility;
  return /strava|garmin|presence|smart|home|notes|calendar|mail|imessage/i.test(name) ? "private" : "public";
}
