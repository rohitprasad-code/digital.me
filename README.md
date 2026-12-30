# Digital Me

An AI twin that answers questions about you, as you, from your own resume, repos, activities and notes. It cites its sources, says so when it doesn't know, and keeps private things private. One owner per install: clone it, add your data in Settings, and it's yours.

## How it works

![Architecture: sources are cleaned, embedded and stored as memory. Each question passes a gate, a router, one of three searches, a language model and final checks before the answer.](docs/images/architecture.png)

<details>
<summary>The same flow as a text diagram</summary>

```mermaid
flowchart LR
  subgraph Sources
    A[Resume, files, links] --> P[Parse, strip contacts, chunk]
    B[GitHub, Strava, notes over MCP] --> P
  end
  P --> E[Embed: Gemini] --> V[(Postgres + pgvector)]

  Q[Question, typed or spoken] --> L[Rate limit, size, moderation]
  L --> R{Route}
  R -->|repeat question| C[(Answer cache)]
  R -->|time question| T[Filter and sort by date]
  R -->|stored facts| H[Hybrid search]
  R -->|live data| G[Agent loop with MCP tools]
  V --> T & H
  T & H & G --> M[LLM: Groq, Gemini, Claude or Ollama]
  M --> K[Grounding check, citations, privacy filter] --> O[Answer with sources]
  O -.-> X[Traces, quality metrics, feedback]
```

</details>

| Part | Where |
|---|---|
| Chat endpoint and orchestration | `app/api/chat/route.ts` |
| Ingestion, chunking, embeddings | `memory/ingest.ts`, `memory/data_processing/`, `jobs/embedding_pipeline.ts` |
| Search, dates, routing, cache | `memory/vector_store/`, `memory/retrieval/`, `memory/router.ts`, `memory/answer_cache.ts` |
| Prompts, variants, providers | `model/prompts/`, `model/providers/` |
| Agent loop and tools | `model/agents/`, `model/registry/`, `mcp_servers/` |
| Guardrails | `model/middleware/`, `utils/rate_limit.ts`, `utils/untrusted.ts` |
| Evals | `eval/` ([guide](eval/README.md)) |

## Results

Measured on this repo's own test sets. They are small (50 questions), so read them as direction rather than precision.

| | First measured | Now |
|---|---|---|
| Right chunk in the top 10 (43 questions) | 57% | 85% |
| Right records for time questions ("my last run", 12 questions) | 58% by similarity | 100% by date |
| Follow-up questions, right chunk in the top 10 (10 questions) | 40% | 85% with query rewriting |
| Correct answers, full set, judged by a second model | not measured | 48 of 50 |
| Typical answer time, warm | 3.9 s | 2.7 s |
| Cost per answer, by model | not measured | $0.0005 to $0.0033 |

## Design decisions

- **Evals before changes.** A change to search, prompts or models stays only if the numbers hold. A reranker was built, measured and dropped: it lowered recall from 82% to 79% and added 6.7 s.
- **Fix the data first.** The biggest search gains came from one embedding model for everything, deleting empty rows and storing key facts as their own chunks, not from search tricks.
- **Dates are filtered, not searched.** "Last run" and "in November" mean nothing to similarity search.
- **Answers are checked before they're shown.** They arrive in one piece after the grounding check; live progress steps cover the wait.
- **The model never holds your phone or email.** They're removed at ingestion and kept out of the prompt, because a rule not to share them can be talked around.
- **Mode sets the tone, credentials set the access.** Saying you're a recruiter changes how the twin talks, never what it can retrieve.
- **Every answer records its versions**: prompt, model, embedding model and index, so a drop in quality can be traced to a change.

More: [cost plan](docs/cost-plan.md), [serving options](docs/serving.md), [credentials](docs/credentials.md), [running and deploying](docs/RUN.md).

## Where your data goes

Everything is stored in your own database and the `workspace/` folder. To answer, the question and the retrieved text go to the model provider you choose, embeddings go to Gemini by default, and voice questions go to Groq to be transcribed. With Ollama for both `LLM_PROVIDER` and `EMBEDDING_PROVIDER`, and no other provider keys set, nothing is sent to a model provider.

## Getting started

You need Node.js 22+, a Postgres database with pgvector ([Neon](docs/NEON_POSTGRES_SETUP.md) works), and a key for one model provider or [Ollama](https://ollama.com).

### 1. Install

```bash
git clone https://github.com/rohitprasad-code/digital.me.git digital-me
cd digital-me
npm install
```

### 2. Configure

Copy `.env.example` to `.env.local`. A minimal setup:

```env
DATABASE_URL=postgres://...
LLM_PROVIDER=groq
GROQ_API_KEY=...
EMBEDDING_PROVIDER=gemini
GEMINI_API_KEY=...
```

GitHub and Strava are optional. Use a fine-grained, read-only GitHub token, and only `read` and `activity:read_all` for Strava; the twin never writes to either.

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

Visitors only see the chat. **Owner sign-in** at the top right takes the `ADMIN_TOKEN` and opens your pages: Review (new facts and answers that failed the fact check), Memory, Tools, Quality, Reports and Settings. In the chat, **Answer for** lets you check what a visitor or a recruiter would be told.

Each memory chunk is `public`, `recruiter` or `private`, set from its source (Strava activities, notes and presence data are private; the resume and public repos are public) and shown in the Memory tab. Visitors are answered only from public chunks. Set `RECRUITER_KEY` and share a link with `?key=…` to give someone recruiter access; `ADMIN_TOKEN` gives you everything. The mode picker changes the tone of answers, never what can be retrieved. Every answer passes an output filter: secrets are removed for everyone, and emails, phone numbers, exact coordinates and anything in `workspace/privacy.json` (`{"blocklist": ["home address", "a name"]}`, plus your profile's phone and email) are removed for anyone but you.

Uploaded documents go to `workspace/knowledge/`, which is never served by URL. Older installs kept them in `public/documents/`: ingest still reads that folder, but the app no longer serves it publicly. Move those files into Settings > Knowledge when convenient.

### 4. Run

```bash
npm run cli ingest   # load your data
npm run dev          # http://localhost:7001
npm run scheduler    # optional: regular syncs, reports and quality checks
```

## Evals

```bash
npm run eval:smoke      # 20 questions, about 30 minutes on Groq's free tier
npm run eval            # all 50
npm run eval:redteam    # prompt injection, privacy and jailbreak attempts
npx vitest run          # unit tests
```

GitHub Actions runs the smoke set on changes to the model, memory or chat code, the full set nightly, and the tests on every push. Release images are built only after the tests, smoke eval and red-team suite pass.

## Before you put it online

```bash
npx tsx scripts/check_public.ts http://localhost:7001
```

It requests every private path without logging in and fails if anything answers. Set `ADMIN_TOKEN` first. The full checklist, rollback steps and uptime checks are in [docs/RUN.md](docs/RUN.md).
