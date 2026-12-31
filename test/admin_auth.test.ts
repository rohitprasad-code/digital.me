import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { isAdminRequest } from "../utils/admin_auth";

const req = (token?: string) =>
  ({ headers: new Headers(token ? { "x-admin-token": token } : {}) }) as unknown as NextRequest;

describe("isAdminRequest", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("requires the matching token when ADMIN_TOKEN is set", () => {
    vi.stubEnv("ADMIN_TOKEN", "s3cret");
    expect(isAdminRequest(req("s3cret"))).toBe(true);
    expect(isAdminRequest(req("wrong"))).toBe(false);
    expect(isAdminRequest(req("s3creT"))).toBe(false); // same length
    expect(isAdminRequest(req())).toBe(false);
  });

  it("without ADMIN_TOKEN, allows only local development", () => {
    vi.stubEnv("ADMIN_TOKEN", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isAdminRequest(req())).toBe(false);
    vi.stubEnv("NODE_ENV", "development");
    expect(isAdminRequest(req())).toBe(true);
  });
});
