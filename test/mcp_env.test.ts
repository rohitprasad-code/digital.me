import { describe, it, expect } from "vitest";
import { serverEnv } from "../utils/mcp_client";
import { McpFileSchema } from "../utils/workspace";

const appEnv = {
  PATH: "/usr/bin", HOME: "/home/me", LANG: "en_US.UTF-8",
  GROQ_API_KEY: "groq-secret", DATABASE_URL: "postgres://secret", ADMIN_TOKEN: "admin-secret",
  GITHUB_PERSONAL_ACCESS_TOKEN: "gh-secret", STRAVA_ACCESS_TOKEN: "strava-secret",
};

describe("serverEnv", () => {
  it("gives a server only the basics plus what it names", () => {
    const env = serverEnv({ passEnv: ["GITHUB_PERSONAL_ACCESS_TOKEN"] }, appEnv);
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/me", LANG: "en_US.UTF-8", GITHUB_PERSONAL_ACCESS_TOKEN: "gh-secret" });
  });
  it("never passes the app's own keys unless asked", () => {
    const env = serverEnv({}, appEnv);
    for (const k of ["GROQ_API_KEY", "DATABASE_URL", "ADMIN_TOKEN", "GITHUB_PERSONAL_ACCESS_TOKEN", "STRAVA_ACCESS_TOKEN"]) expect(env[k], k).toBeUndefined();
  });
  it("adds literal env values last and skips unset names", () => {
    expect(serverEnv({ passEnv: ["MISSING"], env: { NOTES_DIR: "/notes", PATH: "/custom" } }, appEnv)).toEqual({ PATH: "/custom", HOME: "/home/me", LANG: "en_US.UTF-8", NOTES_DIR: "/notes" });
  });
  it("inheritEnv passes everything, for a fully trusted server", () => {
    expect(serverEnv({ inheritEnv: true }, appEnv)).toEqual(appEnv);
  });
  it("settings accept passEnv names and reject anything else", () => {
    expect(McpFileSchema.safeParse({ mcpServers: { a: { command: "x", passEnv: ["GITHUB_TOKEN"] } } }).success).toBe(true);
    expect(McpFileSchema.safeParse({ mcpServers: { a: { command: "x", passEnv: ["A=B"] } } }).success).toBe(false);
  });
});
