import type { NextRequest } from "next/server";
import { timingSafeEqual } from "crypto";

/** Compares two secrets without the time taken revealing how much matched. */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Guards admin-only API routes (they spend LLM calls or write to memory).
 * Set ADMIN_TOKEN and send it as the "x-admin-token" header. Without ADMIN_TOKEN
 * configured, admin routes only work in local development.
 */
export function isAdminRequest(req: NextRequest): boolean {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return process.env.NODE_ENV === "development";
  return sameSecret(req.headers.get("x-admin-token") ?? "", expected);
}
