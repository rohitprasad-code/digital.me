import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  getProfile, saveProfile, getModesFile, saveModesFile, getMcpFile, enabledMcpServers, saveMcpFile,
  safeKnowledgePath, workspaceDir,
} from "../utils/workspace";
import { getSystemPrompt, isValidMode, listModes } from "../model/prompts/core";
import { maskServers, unmaskServers, MASK } from "../utils/mcp_secrets";
import { isPrivateAddress, extensionFor, checkUrl } from "../memory/links";

const original = process.env.WORKSPACE_DIR;
beforeEach(() => {
  process.env.WORKSPACE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
});
afterAll(() => {
  if (original === undefined) delete process.env.WORKSPACE_DIR;
  else process.env.WORKSPACE_DIR = original;
});

describe("workspace files", () => {
  it("seeds profile.json and mcp.json from the older repo files on first read", () => {
    const profile = getProfile();
    expect(typeof profile.profile.name).toBe("string");
    expect(fs.existsSync(path.join(workspaceDir(), "profile.json"))).toBe(true);
    getMcpFile();
    expect(fs.existsSync(path.join(workspaceDir(), "mcp.json"))).toBe(true);
  });

  it("seeds the neutral example files when the older repo files are absent", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "seed-"));
    fs.mkdirSync(path.join(root, "public/codes"), { recursive: true });
    fs.copyFileSync("public/codes/me.example.json", path.join(root, "public/codes/me.example.json"));
    fs.copyFileSync("mcp_config.example.json", path.join(root, "mcp_config.example.json"));
    process.env.WORKSPACE_SEED_ROOT = root;
    try {
      expect(getProfile().profile.name).toBe("Your Name");
      expect(Object.keys(getMcpFile().mcpServers)).toEqual(["notes"]);
      const saved = JSON.parse(fs.readFileSync(path.join(workspaceDir(), "profile.json"), "utf8"));
      expect(saved.profile.name).toBe("Your Name");
    } finally {
      delete process.env.WORKSPACE_SEED_ROOT;
    }
  });

  it("prefers the older repo files over the examples when both exist", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "seed-"));
    fs.mkdirSync(path.join(root, "public/codes"), { recursive: true });
    fs.writeFileSync(path.join(root, "public/codes/me.json"), JSON.stringify({ profile: { name: "Owner" } }));
    fs.copyFileSync("public/codes/me.example.json", path.join(root, "public/codes/me.example.json"));
    process.env.WORKSPACE_SEED_ROOT = root;
    try {
      expect(getProfile().profile.name).toBe("Owner");
      expect(getMcpFile().mcpServers).toEqual({});
    } finally {
      delete process.env.WORKSPACE_SEED_ROOT;
    }
  });

  it("rejects a profile without a name", () => {
    expect(() => saveProfile({ profile: { name: "  " } })).toThrow();
    expect(saveProfile({ profile: { name: "Ada" }, projects: [] }).profile.name).toBe("Ada");
  });

  it("requires a default mode and unique ids", () => {
    const mode = { id: "x", label: "X", description: "", audience: "a", length: "l", tone: "t" };
    expect(() => saveModesFile({ instructions: "", modes: [mode] })).toThrow(/default/);
    expect(() => saveModesFile({ instructions: "", modes: [{ ...mode, id: "default" }, { ...mode, id: "default" }] })).toThrow();
    expect(() => saveModesFile({ instructions: "", modes: [{ ...mode, id: "Bad Id" }] })).toThrow();
  });

  it("hides disabled MCP servers from the app but keeps their settings", () => {
    saveMcpFile({ mcpServers: { a: { command: "npx" }, b: { command: "npx", disabled: true } } });
    expect(Object.keys(enabledMcpServers())).toEqual(["a"]);
    expect(Object.keys(getMcpFile().mcpServers)).toEqual(["a", "b"]);
    expect(() => saveMcpFile({ mcpServers: { c: {} } })).toThrow(/command or a url/);
  });

  it("keeps knowledge paths inside the folder", () => {
    expect(safeKnowledgePath("notes.md")).toContain(path.join("knowledge", "notes.md"));
    expect(() => safeKnowledgePath("../profile.json")).toThrow();
  });
});

describe("system prompt from settings", () => {
  it("builds prompts for custom modes, with the owner's name and instructions", () => {
    saveProfile({ profile: { name: "Ada Lovelace", email: "ada@example.com" } });
    saveModesFile({
      instructions: "Always mention the Analytical Engine.",
      modes: [
        { id: "default", label: "Auto", description: "", audience: "Anyone.", length: "Short.", tone: "Kind." },
        { id: "investor", label: "Investor", description: "For funding talks", audience: "An investor.", length: "Three sentences.", tone: "Crisp." },
      ],
    });
    expect(isValidMode("investor")).toBe(true);
    expect(isValidMode("recruiter")).toBe(false);
    expect(listModes().map((m) => m.id)).toEqual(["default", "investor"]);
    const prompt = getSystemPrompt("investor");
    expect(prompt).toContain("Ada Lovelace's digital twin");
    expect(prompt).toContain("An investor.");
    expect(prompt).toContain("Always mention the Analytical Engine.");
    expect(prompt).not.toContain("ada@example.com");
    expect(getSystemPrompt("missing")).toContain("Anyone.");
  });

  it("falls back to the built-in modes when modes.json is broken", () => {
    fs.mkdirSync(workspaceDir(), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir(), "modes.json"), JSON.stringify({ modes: [] }));
    expect(getModesFile().modes.some((m) => m.id === "default")).toBe(true);
  });
});

describe("MCP secrets", () => {
  it("masks env and header values and restores them when sent back unchanged", () => {
    const stored = { gh: { command: "npx", env: { TOKEN: "secret-1", EMPTY: "" }, headers: { Authorization: "Bearer x" } } };
    const masked = maskServers(stored);
    expect(masked.gh.env).toEqual({ TOKEN: MASK, EMPTY: "" });
    expect(JSON.stringify(masked)).not.toContain("secret-1");
    const back = unmaskServers({ gh: { ...masked.gh, env: { TOKEN: MASK, NEW: "n" } } }, stored);
    expect(back.gh.env).toEqual({ TOKEN: "secret-1", NEW: "n" });
    expect((back.gh as Record<string, unknown>).headers).toEqual({ Authorization: "Bearer x" });
  });
});

describe("link guards", () => {
  it("flags private and loopback addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.5", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  it("refuses local, private and non-http links", async () => {
    await expect(checkUrl("http://localhost:3000")).rejects.toThrow(/Local/);
    await expect(checkUrl("http://169.254.169.254/latest")).rejects.toThrow(/Private/);
    await expect(checkUrl("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(checkUrl("https://user:pw@example.com")).rejects.toThrow(/credentials/);
  });

  it("stores llms.txt as markdown and picks types from the response", () => {
    expect(extensionFor("text/plain", new URL("https://x.dev/llms.txt"))).toBe(".md");
    expect(extensionFor("text/html; charset=utf-8", new URL("https://x.dev/post"))).toBe(".html");
    expect(extensionFor("application/pdf", new URL("https://x.dev/cv"))).toBe(".pdf");
    expect(extensionFor("image/png", new URL("https://x.dev/a.png"))).toBeNull();
  });
});
