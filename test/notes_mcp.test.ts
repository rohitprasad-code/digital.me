import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { listNotes, readNote, searchNotes, parseNote, safeResolve, splitSections } from "../mcp_servers/notes/notes";
import { splitIntoItems } from "../memory/data_processing/mcp_items";

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "notes-"));
  await fs.mkdir(path.join(dir, "ideas"));
  await fs.writeFile(
    path.join(dir, "ideas", "garden.md"),
    "---\ntitle: Garden plan\ntags: [home, plants]\ndate: 2026-03-01\n---\n# ignored heading\nTomatoes along the fence.",
  );
  await fs.writeFile(path.join(dir, "books.md"), "# Reading list\nDesigning Data-Intensive Applications.");
  await fs.writeFile(path.join(dir, ".hidden.md"), "secret");
  await fs.writeFile(path.join(dir, "image.png"), "not a note");
});

afterAll(() => fs.rm(dir, { recursive: true, force: true }));

describe("notes folder", () => {
  it("parses front matter, falling back to the heading and file name", () => {
    const fm = parseNote("a.md", "---\ntitle: T\ntags: x, y\n---\nbody", new Date(0));
    expect(fm).toMatchObject({ title: "T", tags: ["x", "y"], body: "body" });
    expect(parseNote("b.md", "# Head\ntext", new Date(0)).title).toBe("Head");
    expect(parseNote("dir/c.md", "plain", new Date(0)).title).toBe("c");
  });

  it("lists Markdown notes only, skipping hidden files", async () => {
    const ids = (await listNotes(dir)).map((n) => n.id).sort();
    expect(ids).toEqual(["books.md", "ideas/garden.md"]);
  });

  it("treats a missing folder as empty", async () => {
    expect(await listNotes(path.join(dir, "nope"))).toEqual([]);
  });

  it("searches title, tags and body, needing every word", async () => {
    expect((await searchNotes(dir, "plants fence")).map((n) => n.id)).toEqual(["ideas/garden.md"]);
    expect(await searchNotes(dir, "plants books")).toEqual([]);
  });

  it("refuses paths outside the folder", async () => {
    expect(() => safeResolve(dir, "../etc/passwd")).toThrow("outside");
    await expect(readNote(dir, "../../etc/hosts")).rejects.toThrow("outside");
  });

  it("splits a long note at # and ## headings, keeping the parent heading", () => {
    const note = parseNote("log.md", "intro line\n# Trip\ntext a\n## Theory\ntext b\n# Budget\ntext c", new Date(0));
    const parts = splitSections(note);
    expect(parts.map((p) => [p.id, p.title, p.body])).toEqual([
      ["log.md#intro", "Trip", "intro line"],
      ["log.md#trip", "Trip", "text a"],
      ["log.md#trip/theory", "Trip — Theory", "text b"],
      ["log.md#budget", "Budget", "text c"],
    ]);
    expect(splitSections(parseNote("plain.md", "no headings", new Date(0)))).toHaveLength(1);
  });

  it("becomes one ingest item per note with the config template", async () => {
    const notes = await listNotes(dir);
    const items = splitIntoItems(notes, "notes", "list_notes", {
      itemTemplate: 'My note "{title}" (tags: {tags}; updated {updated_at:date}):\n{body}',
    })!;
    expect(items).toHaveLength(2);
    const garden = items.find((i) => i.key === "ideas/garden.md")!;
    expect(garden.text).toContain('My note "Garden plan" (tags: home,plants;');
    expect(garden.text).toContain("Tomatoes along the fence.");
    expect(garden.occurredAt).toBe("2026-03-01T00:00:00.000Z");
  });
});

describe("notes MCP server over stdio", () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: path.resolve("node_modules/.bin/tsx"),
        args: ["mcp_servers/notes/server.ts"],
        env: { ...(process.env as Record<string, string>), NOTES_DIR: dir },
      }),
    );
  }, 30_000);

  afterAll(() => client?.close());

  it("lists its tools", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["list_notes", "read_note", "search_notes"]);
  });

  it("answers a tool call", async () => {
    const res = await client.callTool({ name: "search_notes", arguments: { query: "reading" } });
    const hits = JSON.parse((res.content as { text: string }[])[0].text);
    expect(hits[0]).toMatchObject({ id: "books.md", title: "Reading list" });
  });

  it("returns an error result for a bad id instead of crashing", async () => {
    const res = await client.callTool({ name: "read_note", arguments: { id: "../x.md" } });
    expect(res.isError).toBe(true);
  });

  it("exposes each note as a resource", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(["note:///books.md", "note:///ideas/garden.md"]);
    const read = await client.readResource({ uri: "note:///ideas/garden.md" });
    expect((read.contents[0] as { text: string }).text).toContain("Tomatoes");
  });
});

describe("notes server config", () => {
  it("ingests through list_notes only, not through resources too", async () => {
    const cfg = JSON.parse(await fs.readFile("mcp_config.json", "utf8")).mcpServers.notes;
    expect(cfg.ingestResources).toBe(false);
    expect(cfg.ingest).toEqual([expect.objectContaining({ tool: "list_notes", category: "static" })]);
  });
});

