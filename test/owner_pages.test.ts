import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/viewer/route";
import { adminRequest, registerSignIn, signIn } from "@/app/components/admin_fetch";
import { needsReview } from "@/utils/review";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("needsReview", () => {
  it("is only true for a failed answer nobody dealt with", () => {
    expect(needsReview({ isSafe: false })).toBe(true);
    expect(needsReview({ isSafe: false, corrected: true })).toBe(false);
    expect(needsReview({ isSafe: true })).toBe(false);
  });
});

describe("GET /api/viewer", () => {
  const ask = async (headers: Record<string, string> = {}) => (await GET(new NextRequest("http://x/api/viewer", { headers }))).json();

  it("calls only the holder of the admin token the owner", async () => {
    vi.stubEnv("ADMIN_TOKEN", "admin-secret");
    expect(await ask()).toEqual({ viewer: "public", ownerLogin: true });
    expect(await ask({ "x-admin-token": "wrong" })).toEqual({ viewer: "public", ownerLogin: true });
    expect(await ask({ "x-admin-token": "admin-secret" })).toEqual({ viewer: "owner", ownerLogin: true });
  });

  it("offers no sign-in when the server has no token", async () => {
    vi.stubEnv("ADMIN_TOKEN", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(await ask()).toEqual({ viewer: "public", ownerLogin: false });
  });
});

describe("owner requests", () => {
  const stored = new Map<string, string>();
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const right = (init.headers as Record<string, string>)["x-admin-token"] === "right";
      if (url === "/api/viewer") return reply({ viewer: right ? "owner" : "public", ownerLogin: true });
      return right ? reply({ ok: true }) : reply({ error: "Owner only" }, 403);
    });
  });

  it("keeps a token only when the server accepts it", async () => {
    expect(await signIn("wrong")).toBe(false);
    expect(stored.size).toBe(0);
    expect(await signIn("right")).toBe(true);
    expect(stored.size).toBe(1);
  });

  it("asks once for requests refused together, then retries them", async () => {
    const ask = vi.fn(() => signIn("right"));
    const unregister = registerSignIn(ask);
    const answers = await Promise.all([adminRequest("/api/a"), adminRequest("/api/b")]);
    unregister();
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("passes the refusal on when sign-in is cancelled", async () => {
    const unregister = registerSignIn(async () => false);
    expect((await adminRequest("/api/a")).status).toBe(403);
    unregister();
  });
});
