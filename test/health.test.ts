import { describe, it, expect, vi } from "vitest";
import { checkHealth } from "../utils/health";
import { isChallenge, privateDocuments } from "../scripts/check_public";

const up = async () => {};
const down = async () => {
  throw new Error("nope");
};
const run = (over: Partial<Parameters<typeof checkHealth>[0]>) =>
  checkHealth({ store: up, provider: up, preferred: "groq", backups: ["gemini", "ollama"], timeoutMs: 20, ...over });

describe("checkHealth", () => {
  it("is ok on the preferred provider, without asking the backups", async () => {
    const provider = vi.fn(up);
    expect(await run({ provider })).toEqual({ status: "ok", store: true, provider: "groq" });
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it("is degraded when only a backup works", async () => {
    const provider = async (id: string) => (id === "gemini" ? undefined : down());
    expect(await run({ provider })).toEqual({ status: "degraded", store: true, provider: "gemini" });
  });
  it("is down without a provider or without the store", async () => {
    expect((await run({ provider: down })).status).toBe("down");
    expect((await run({ store: down })).status).toBe("down");
  });
  it("counts a check that hangs as down", async () => {
    expect((await run({ store: () => new Promise(() => {}) })).status).toBe("down");
  });
});

describe("privateDocuments", () => {
  it("counts anything a visitor shouldn't be listed", () => {
    expect(
      privateDocuments([
        { metadata: { source: "me.json", visibility: "public" } },
        { metadata: { source: "mcp:strava:activities", visibility: "public" } }, // mislabelled still counts
        { metadata: { source: "resume.pdf" } }, // an old build that doesn't label chunks
      ]),
    ).toBe(2);
  });
});

describe("isChallenge", () => {
  it("tells a bot check from the app's own 403", () => {
    expect(isChallenge(new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } }))).toBe(true);
    expect(isChallenge(new Response("", { status: 403 }))).toBe(false);
  });
});
