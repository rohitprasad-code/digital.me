# Digital Me

Digital Me is an AI-powered personal digital twin. It's designed to ingest your personal data (resume, GitHub activity, etc.) and use a local LLM (via Ollama) to answer questions as if it were you.

## Features

| Category                      | Details                                                                                                          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **RAG Pipeline**              | Retrieval-Augmented Generation grounded in your personal data for accurate, contextual answers                   |
| **Smart Memory Router**       | Keyword & LLM-based query classification across Static, Dynamic, and Conversational memory types                 |
| **Structure-Aware Ingestion** | Two-stage document pipeline — parses PDFs & text into structured sections, then chunks with configurable overlap |
| **Multi-Source Data**         | Resume (PDF), `me.json` identity config, GitHub (profile + repos + commits), Strava (activities)                 |
| **CLI Interface**             | `chat` and `ingest` commands powered by [Commander](https://github.com/tj/commander.js)                          |
| **Next.js API**               | RESTful chat endpoint with full RAG orchestration                                                                |
| **100% Local**                | Powered by Ollama (Llama 3) — your data never leaves your machine                                                |

## 🏗️ Architecture

```
┌──────────────┐     ┌──────────────┐     ┌──────────────────┐
│   CLI Chat   │────▶│  Next.js API │────▶│   Ollama (LLM)   │
└──────────────┘     └─────┬────────┘     └──────────────────┘
                           │                       ▲
                           ▼                       │
                    ┌──────────────┐         ┌─────┴───────┐
                    │ Memory Router│────────▶│ Vector Store│
                    └──────┬───────┘         └─────┬───────┘
                           │                       ▲
              ┌────────────┼────────────┐          │
              ▼            ▼            ▼          │
        ┌──────────┐ ┌──────────┐ ┌──────────┐     │
        │  Static  │ │ Dynamic  │ │ Conversa-│     │
        │  Memory  │ │  Memory  │ │  tional  │     │
        └──────────┘ └──────────┘ └──────────┘     │
              │            │                       │
              ▼            ▼                       │
        ┌──────────┐ ┌──────────┐                  │
        │Resume/PDF│ │ GitHub   │                  │
        │ me.json  │ │ Strava   │──────────────────┘
        └──────────┘ └──────────┘
```

## 📁 Project Structure

```
digital-me/
├── app/
│   ├── api/              # Next.js API Route Handlers (chat, report, mcp, models)
│   │   ├── chat/route.ts     # Chat completion + RAG orchestration
│   │   └── report/route.ts   # Report retrieval & generation
│   ├── components/       # Frontend UI components (ChatInterface, WeeklyReport, etc.)
│   ├── globals.css       # Global styles (Tailwind CSS)
│   ├── layout.tsx        # App layout
│   └── page.tsx          # Main application page
├── cli/
│   ├── index.ts          # CLI entrypoint (Commander)
│   └── chat.ts           # Interactive chat session
├── memory/
│   ├── ingest.ts         # Orchestrates dynamic MCP-based ingestion pipeline
│   ├── router.ts         # MemoryRouter — routes queries by type
│   ├── vector_store/     # Embedding storage & cosine similarity search (JSON vector store)
│   └── data_processing/  # Document parsing (PDF, JSON, HTML, Text) & chunking
│       └── parsers/      # Parsers for PDF, Markdown, JSON and HTML
├── model/
│   ├── agents/           # Specialized agents (Groq agent, Semantic Router, JSON agent)
│   ├── middleware/       # LLM provider middleware (caching, rate limiting, logging)
│   ├── providers/        # LLM providers (Ollama, Gemini, Groq, GPT)
│   └── prompts/          # System prompts & prompt templates
├── public/               # Raw static data sources
│   ├── codes/            # Structured config (e.g., me.json, router_config.json)
│   └── documents/        # Legacy uploads (read by ingest, not served); new ones go to workspace/knowledge
└── scripts/
    └── dev-cli.js        # Dev helper for CLI execution
```

## 📋 Prerequisites

- **Node.js** v18+
- **Ollama** installed and running — pull a model:
  ```bash
  ollama pull llama3
  ```
- **GitHub Token** — a [fine-grained token](https://github.com/settings/personal-access-tokens/new), read-only: *Public repositories* (or only the repos you choose), Repository permissions → Contents and Metadata **read-only**, no account permissions, with an expiry date. The twin only reads repos and commits.
- **Strava Token** — API token with read-only scopes: `read`, `activity:read_all` (the twin never writes to Strava, so leave out `activity:write`)

## 🚀 Getting Started

### 1. Clone & Install

```bash
git clone https://github.com/yourusername/digital-me.git
cd digital-me
npm install
```

### 2. Configure Environment

Create a `.env.local` file in the project root:

```env
# LLM Provider (ollama, gemini, groq, gpt)
LLM_PROVIDER=ollama

# GitHub MCP server (fine-grained, read-only)
GITHUB_PERSONAL_ACCESS_TOKEN=your_github_token

# Strava MCP server (scopes: read, activity:read_all)
STRAVA_ACCESS_TOKEN=your_strava_token
STRAVA_REFRESH_TOKEN=your_strava_refresh_token
STRAVA_CLIENT_SECRET=your_strava_client_secret

# Optional: Override API URL
# e.g.:
# DIGITAL_ME_API_URL=http://localhost:7001/api
```

### 3. First-run setup

Everything that makes the twin yours lives in a gitignored `workspace/` folder (or the folder in `WORKSPACE_DIR`). A fresh clone starts as a neutral twin:

- `workspace/profile.json` is seeded from `public/codes/me.json` if it exists, otherwise from `public/codes/me.example.json`.
- `workspace/mcp.json` is seeded from `mcp_config.json` if it exists, otherwise from `mcp_config.example.json` (just the in-repo notes server).

Then start the app and open **Settings**:

1. **Profile**: your name, role, location, bio, and any other details (experience, projects, links) as JSON.
2. **Modes**: the answer modes visitors can pick, plus extra system prompt instructions.
3. **MCP servers**: the tools the twin can call. Secrets are masked in the UI and kept in `workspace/mcp.json`.
4. **Knowledge**: drop files or add links. They are stored in `workspace/knowledge/` and ingested into memory.

Each MCP server starts with only basic variables (`PATH`, `HOME`, locale) plus the ones its `passEnv` lists, so a third-party server never sees your LLM keys, database URL or admin token; `inheritEnv: true` passes everything, for a server you fully trust. Every credential, its scope and how to rotate it is listed in [docs/credentials.md](docs/credentials.md).

Set `ADMIN_TOKEN` in `.env` before you expose the app beyond your own machine; Settings and other admin actions require it.

Each memory chunk is `public`, `recruiter` or `private`, set from its source (Strava activities, notes and presence data are private; the resume and public repos are public) and shown in the Memory tab. Visitors are answered only from public chunks. Set `RECRUITER_KEY` and share a link with `?key=…` to give someone recruiter access; `ADMIN_TOKEN` gives you everything. The mode picker changes the tone of answers, never what can be retrieved. Every answer passes an output filter: secrets are removed for everyone, and emails, phone numbers, exact coordinates and anything in `workspace/privacy.json` (`{"blocklist": ["home address", "a name"]}`, plus your profile's phone and email) are removed for anyone but you.

Uploaded documents go to `workspace/knowledge/`, which is never served by URL. Older installs kept them in `public/documents/`: ingest still reads that folder, but the app no longer serves it publicly. Move those files into Settings > Knowledge when convenient.

### 4. Run

```bash
# Terminal 1 — Start the API server
npm run dev

# Terminal 2 — Ingest your data into the vector store
npm run cli ingest

# Terminal 3 — Run the scheduler
npm run scheduler

# Terminal 4 — Start chatting with your digital twin
npm run cli chat
```

## 🧰 Available Scripts

| Script               | Description                                   |
| -------------------- | --------------------------------------------- |
| `npm run dev`        | Start the Next.js dev server                  |
| `npm run build`      | Production build                              |
| `npm run start`      | Start production server                       |
| `npm run cli ingest` | Ingest all data sources into the vector store |
| `npm run cli sync`   | Sync latest changes into vector store         |
| `npm run cli chat`   | Launch the interactive chat CLI               |
| `npm run test`       | Run tests with Vitest                         |
| `npm run lint`       | Lint with ESLint                              |
| `npm run scheduler`  | Run the scheduler                             |

## 🔮 Roadmap

- [x] **More Integrations** — LinkedIn, Instagram, Google Fit
- [ ] **Dynamic Modes** — Intent-based persona switching (Recruiter vs. Friend mode)
- [ ] **Rich Responses** — Serve visual UI components (GitHub stats, heatmaps, activity charts)
- [ ] **Hardware Integration** — ESP32 sensors for live status, room presence & ambient interaction
- [ ] **Voice Interface** — Conversational voice input/output
- [ ] **On-Device Inference** — Run smaller models directly on edge hardware
- [ ] **Agent Scheduling** — Automated periodic data refresh & proactive notifications
