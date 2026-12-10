import fs from "fs/promises";
import path from "path";
import { log } from "../../../utils/logger";
import { EmbeddingPipeline } from "../../../jobs/embedding_pipeline";

// Keys that are config, not facts about the person.
const SKIP_KEYS = new Set(["system"]);

const label = (key: string) =>
  key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const isPrimitive = (v: unknown) =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/**
 * Turns a JSON value into readable text. Plain prose embeds better and costs
 * far fewer tokens than raw JSON punctuation.
 */
function toText(value: unknown): string {
  if (isPrimitive(value)) return String(value);
  if (Array.isArray(value)) {
    return value.every(isPrimitive)
      ? value.join(", ")
      : value.map((v) => `- ${toText(v)}`).join("\n");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .map(([k, v]) => `${label(k)}: ${toText(v)}`)
      .join(Array.isArray(value) ? "\n" : "; ");
  }
  return "";
}

type Obj = Record<string, unknown>;
const SITE_NAMES: Record<string, string> = { github: "GitHub", linkedin: "LinkedIn", leetcode: "LeetCode", twitter: "X (Twitter)" };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/**
 * Short single-fact chunks pulled out of a profile JSON. A long section
 * ("Profile: name; role; bio; location; ...") embeds as a blur of all its
 * fields, so "Which city do you live in?" never ranked it in the top 40. One
 * fact per chunk gives each question something that matches it directly.
 * The original field text ("Location: ...") is kept so the facts read the
 * same as the section they come from. Email and phone are left out.
 */
export function keyFacts(data: Obj): { name: string; text: string }[] {
  const facts: { name: string; text: string }[] = [];
  const profile = (data.profile ?? {}) as Obj;
  const name = str(profile.name);

  const location = str(profile.location);
  if (location) {
    const parts = location.split(",").map((p) => p.trim());
    facts.push({
      name: "location",
      text: `Where I live: Location: ${location}. I live in the city of ${parts[0]}, in ${parts.at(-1)}${parts.length > 2 ? ` (${parts[1]})` : ""}.`,
    });
  }

  const jobs = Array.isArray(data.experience) ? (data.experience as Obj[]) : [];
  const current = jobs.find((j) => /present|current|now/i.test(String(j.duration ?? "")));
  if (current && str(current.role) && str(current.company)) {
    const since = String(current.duration).split(/\s*-\s*/)[0];
    facts.push({
      name: "current_job",
      text: `Where I work now: Role: ${current.role} (${current.duration}); Company: ${current.company}${str(current.location) ? `; Location: ${current.location}` : ""}. I currently work as ${current.role} at ${current.company}, since ${since}.`,
    });
  }

  const handles = { ...((data.social_handles ?? {}) as Obj), ...(str(profile.github) && { github: profile.github }) };
  for (const [site, url] of Object.entries(handles)) {
    const u = str(url);
    if (!u) continue;
    const username = u.replace(/\/+$/, "").split("/").at(-1);
    const siteName = SITE_NAMES[site.toLowerCase()] ?? label(site);
    facts.push({ name: `${site}_handle`, text: `My ${siteName} username is ${username} (${u}).` });
  }

  if (name && (str(profile.role) || str(profile.bio))) {
    facts.push({
      name: "about_me",
      text: `About me in short: I'm ${name}${str(profile.role) ? `, a ${profile.role}` : ""}${current ? `, currently ${current.role} at ${current.company}` : ""}. ${str(profile.bio) ?? ""}`.trim(),
    });
  }
  return facts;
}

export class JsonParser {
  static async parse(filePath: string, pipeline: EmbeddingPipeline) {
    const filename = path.basename(filePath);
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(await fs.readFile(filePath, "utf-8"));
    } catch (error) {
      log.error(
        "Error reading static JSON " + filePath,
        error instanceof Error ? error.message : "Unknown error",
      );
      return;
    }

    let synced = 0;
    for (const [key, value] of Object.entries(data)) {
      if (SKIP_KEYS.has(key) || value == null) continue;
      // One failing section must not stop the rest from being ingested.
      try {
        // Hash the section's own text (no rawSource): editing one section only
        // re-embeds that section, and format changes replace the old rows.
        await pipeline.syncDocument(`${label(key)}: ${toText(value)}`, {
          source: filename,
          type: key,
        });
        synced++;
      } catch (error) {
        log.error(
          `Error ingesting "${key}" from ${filename}`,
          error instanceof Error ? error.message : "Unknown error",
        );
      }
    }
    for (const fact of keyFacts(data)) {
      try {
        await pipeline.syncDocument(fact.text, { source: filename, type: "key_fact", name: fact.name });
        synced++;
      } catch (error) {
        log.error(`Error ingesting key fact "${fact.name}" from ${filename}`, error instanceof Error ? error.message : "Unknown error");
      }
    }
    log.success(`Successfully ingested ${filename} (${synced} sections)`);
  }
}
