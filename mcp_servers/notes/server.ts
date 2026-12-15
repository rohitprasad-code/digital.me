/**
 * Notes MCP server (stdio). Exposes a folder of Markdown notes to any MCP
 * client: tools for the model to call, and one resource per note for clients
 * that browse and attach context themselves.
 *
 *   NOTES_DIR=data/notes npx tsx mcp_servers/notes/server.ts
 */
import path from "path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { listNotes, readNote, searchNotes, splitSections, type Note } from "./notes";

const NOTES_DIR = path.resolve(process.env.NOTES_DIR || "data/notes");
const PREVIEW = 300;

const preview = (n: Note) => ({
  id: n.id,
  title: n.title,
  tags: n.tags,
  updated_at: n.updated_at,
  preview: n.body.slice(0, PREVIEW),
});
const asText = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

const server = new McpServer({ name: "notes", version: "1.0.0" });

server.registerTool(
  "list_notes",
  {
    description:
      "List Rohit's personal notes, newest first. includeBody returns full text (used for ingestion); otherwise a 300-character preview. bySection splits each note at its # and ## headings.",
    inputSchema: {
      includeBody: z.boolean().optional(),
      bySection: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
  },
  async ({ includeBody, bySection, limit }) => {
    const all = await listNotes(NOTES_DIR);
    const notes = bySection ? all.flatMap(splitSections) : all.slice(0, limit ?? 200);
    return asText(includeBody ? notes : notes.map(preview));
  },
);

server.registerTool(
  "search_notes",
  {
    description:
      "Find Rohit's notes containing every word of the query, e.g. {\"query\": \"reading list\"}. Returns previews; call read_note for the full text.",
    inputSchema: {
      query: z.string().min(1),
      limit: z.number().int().min(1).max(10).optional(),
    },
  },
  async ({ query, limit }) => asText((await searchNotes(NOTES_DIR, query, limit)).map(preview)),
);

server.registerTool(
  "read_note",
  {
    description: "Full text of one note by its id from list_notes or search_notes, e.g. {\"id\": \"ideas/side-projects.md\"}.",
    inputSchema: { id: z.string().min(1) },
  },
  async ({ id }) => {
    try {
      return asText(await readNote(NOTES_DIR, id));
    } catch (err) {
      return { ...asText({ error: err instanceof Error ? err.message : String(err) }), isError: true };
    }
  },
);

// Resources: the same notes, addressed by URI, for clients that let the user
// pick context instead of the model calling a tool.
server.registerResource(
  "note",
  new ResourceTemplate("note:///{+id}", {
    list: async () => ({
      resources: (await listNotes(NOTES_DIR)).map((n) => ({
        uri: `note:///${n.id}`,
        name: n.title,
        mimeType: "text/markdown",
      })),
    }),
  }),
  { description: "One Markdown note", mimeType: "text/markdown" },
  async (uri, { id }) => {
    const note = await readNote(NOTES_DIR, decodeURIComponent(String(id)));
    return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: note.body }] };
  },
);

server.connect(new StdioServerTransport()).catch((err) => {
  console.error("notes MCP server failed to start", err);
  process.exit(1);
});
