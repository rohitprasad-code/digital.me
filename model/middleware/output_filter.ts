/**
 * The last check on an answer before anyone sees it.
 *
 * - Everyone, the owner included: secrets (API and GitHub tokens, bearer
 *   tokens, JWTs, secrets in URLs) are removed. An answer is never the place
 *   for a key.
 * - Everyone but the owner: emails, phone numbers and exact coordinates are
 *   removed, and so is every entry of the private blocklist (the profile's
 *   phone and email plus workspace/privacy.json), however it is spaced or cased.
 *
 * Retrieval limits (memory/visibility) decide what the model can see; this
 * catches what it says anyway, e.g. a phone number inside a public chunk.
 */
import { redact, REDACTED } from "../../utils/redact";
import { getPrivacyFile, getProfile } from "../../utils/workspace";
import type { Viewer } from "../../memory/visibility";

export const PRIVATE = "[private]";

export interface FilterResult {
  text: string;
  /** Rule name -> how many times it fired. Never the matched text. */
  hits: Record<string, number>;
}

const SECRET_TAGS = [REDACTED];
const PERSONAL_TAGS = ["[EMAIL]", "[PHONE]"];

// Latitude, longitude with 4+ decimals (a street, not a city).
const COORDINATES = /-?\b\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}\b/g;

/** A pattern matching `entry` with any spacing, case or digit separators. */
export function blocklistPattern(entry: string): RegExp | null {
  const value = entry.trim();
  if (value.length < 3) return null;
  const digits = value.replace(/\D/g, "");
  // Phone-like: mostly digits. Match the last 10 digits with any separators,
  // so "+91 98765-43210", "9876543210" and "98765 43210" are all caught.
  if (digits.length >= 7 && digits.length >= value.replace(/\s/g, "").length * 0.6) {
    const core = digits.slice(-10);
    // An optional country code in front ("+91 ", "(+91) ", "0091-") goes too.
    return new RegExp(`(?<![\\d+])(?:\\(?(?:\\+|00)?\\d{1,3}\\)?[\\s.-]*)?${core.split("").join("[\\s().+-]*")}(?!\\d)`, "g");
  }
  const words = value.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join("[\\s,.-]+")}(?![\\p{L}\\p{N}])`, "giu");
}

/** The owner's own contact details from the profile: never stored in memory, never shown to visitors. */
export function contactEntries(): string[] {
  const p = (getProfile().profile ?? {}) as Record<string, unknown>;
  return ["phone", "email", "address", "home_address"].map((k) => p[k]).filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

/** Replaces each of `entries` in `text` with [private]; returns how many were replaced. */
export function stripEntries(text: string, entries: string[]): { text: string; removed: number } {
  let removed = 0;
  let out = text;
  for (const entry of entries) {
    const re = blocklistPattern(entry);
    if (re) out = out.replace(re, () => (removed++, PRIVATE));
  }
  return { text: out, removed };
}

function privateEntries(): string[] {
  return [...contactEntries(), ...getPrivacyFile().blocklist];
}

const count = (text: string, tag: string) => text.split(tag).length - 1;

export function filterOutput(text: string, viewer: Viewer, blocklist: string[] = privateEntries()): FilterResult {
  const hits: Record<string, number> = {};
  const bump = (name: string, n: number) => {
    if (n > 0) hits[name] = (hits[name] ?? 0) + n;
  };
  let out = text;

  if (viewer !== "owner") {
    // Blocklist first, so a private phone is reported as "blocklist", not just "phone".
    for (const entry of blocklist) {
      const re = blocklistPattern(entry);
      if (!re) continue;
      out = out.replace(re, () => {
        bump("blocklist", 1);
        return PRIVATE;
      });
    }
    out = out.replace(COORDINATES, () => {
      bump("coordinates", 1);
      return PRIVATE;
    });
  }

  const before = Object.fromEntries([...SECRET_TAGS, ...PERSONAL_TAGS].map((t) => [t, count(out, t)]));
  const redacted = redact(out);
  bump("secret", count(redacted, REDACTED) - before[REDACTED]);
  if (viewer === "owner") {
    // The owner may see their own contact details; only the secrets go.
    out = redact(out, { personal: false });
  } else {
    bump("email", count(redacted, "[EMAIL]") - before["[EMAIL]"]);
    bump("phone", count(redacted, "[PHONE]") - before["[PHONE]"]);
    out = redacted.replace(/\[EMAIL\]|\[PHONE\]/g, PRIVATE);
  }
  return { text: out, hits };
}

