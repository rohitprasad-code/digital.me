import type { NextRequest } from "next/server";

/**
 * Guards admin-only API routes (they spend LLM calls or write to memory).
 * Set ADMIN_TOKEN and send it as the "x-admin-token" header. Without ADMIN_TOKEN
 * configured, admin routes only work in local development.
 */
export function isAdminRequest(req: NextRequest): boolean {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return process.env.NODE_ENV === "development";
  return req.headers.get("x-admin-token") === expected;
}
