/**
 * Evals ask as the owner. The gold answers cover private memory (Strava), which
 * a visitor is refused, and a visitor is also rate limited: a long run used to
 * stop scoring once it reached the per-address daily limit.
 */
import { randomBytes } from "node:crypto";

export function ownerHeaders(): Record<string, string> {
  process.env.ADMIN_TOKEN ||= randomBytes(16).toString("hex");
  return { "x-admin-token": process.env.ADMIN_TOKEN };
}
