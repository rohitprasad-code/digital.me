# Credentials

Every secret the app uses, what it can do, who receives it, and how to replace
it. Secrets live in `.env.local` (never committed) and, for CI, in GitHub
Actions secrets. MCP servers receive only the variables listed in their
`passEnv` (see `workspace/mcp.json`), never the whole environment.

| Credential | Scope it should have | Used by | If leaked, an attacker could… | Rotate |
|---|---|---|---|---|
| `GROQ_API_KEY` | API key (no scopes on Groq) | chat, grounding, judge, evals | run models on your account until the free-tier limits are used up, so the twin goes slow or down | console.groq.com → API Keys → create a new key, update `.env.local` and the Actions secret, delete the old key |
| `GEMINI_API_KEY` | API key restricted to the Generative Language API | embeddings, fallback chat, grounding in CI | use your Gemini quota (or bill a paid project) | Google AI Studio → API keys → create, update, delete the old one; restrict it to that API |
| `DATABASE_URL` | a database role that owns only the app's tables (not the Postgres superuser) | vector store, logs, evals, scripts | **read every stored chunk (private notes, Strava, the hallucination log), change or delete memory** | create a new password for the role in Neon/Postgres, update `.env.local` and the Actions secret |
| `ADMIN_TOKEN` | the app's owner role | admin routes, Settings, owner retrieval | see private memory, change settings and MCP servers (which run commands on the host) | generate a new random value (`openssl rand -hex 32`), update `.env.local`, restart |
| `RECRUITER_KEY` | the app's recruiter role | recruiter links (`?key=…`) | see recruiter-level chunks (career, resume) | change the value and send new links |
| `DIGITAL_ME_PROXY_SECRET` | only vouches for a visitor's address (`X-Visitor-IP`) | the portfolio site's server (Cloudflare Pages) | get around the per-visitor chat limit; the daily limit for everyone still holds | generate a new random value (`openssl rand -hex 32`), update `.env.local` and Cloudflare, restart |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | **fine-grained, read-only**: public repos or chosen repos; Contents + Metadata read; expiry set | GitHub MCP server only | read the repos it can see (the same as the public, for public-only) | github.com → Settings → Developer settings → Fine-grained tokens → regenerate; update `.env.local` |
| `STRAVA_ACCESS_TOKEN`, `STRAVA_REFRESH_TOKEN`, `STRAVA_CLIENT_SECRET` | `read,activity:read_all` (no `activity:write`, no `profile:write`) | Strava MCP server only | read every activity, **including private ones and GPS routes**, and keep refreshing access with the refresh token | strava.com/settings/apps → revoke access, re-authorise with `scope=read,activity:read_all`; reset the client secret under My API Application |
| Tuya keys (`TUYA_API_*`) | the smart-home server's own `.env` | smart-home MCP server only | read and **control** the devices on that Tuya account | Tuya IoT platform → Cloud project → reset the Access Secret |
| `DOCKERHUB_TOKEN` (CI) | Docker Hub access token, Read & Write to this repo only | the image publish workflow | push a malicious image under your name | Docker Hub → Account settings → Personal access tokens |

Not used by any code and safe to remove from `.env.local`: `GITHUB_TOKEN`
(same token as `GITHUB_PERSONAL_ACCESS_TOKEN`), `GITHUB_USERNAME`,
`STRAVA_EXPIRES_AT`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`,
`LINKEDIN_ACCESS_TOKEN`.

## Model-triggered writes

Each MCP server has an `allowedTools` list, enforced in `utils/mcp_client.ts`
before a call reaches the server. Only read tools are listed, so even with a
broader token the model can't create issues, update Strava or switch devices.
The token scope is the second line of defence if that list is ever widened.
