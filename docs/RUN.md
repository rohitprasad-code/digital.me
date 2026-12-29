# How to Run Digital Me

This document provides comprehensive instructions on how to run the Digital Me project across various environments.

## 1. Local Development (Node.js & Ollama)

### Prerequisites
- Node.js (v22+)
- Ollama installed locally

### Steps
1. **Start Ollama** with your preferred model in a separate terminal:
   ```bash
   ollama run llama3
   ```
2. **Install dependencies** in the root directory:
   ```bash
   npm install
   ```
3. **Configure Environment Variables**:
   Ensure `.env.local` is present with necessary tokens (GitHub, Strava, etc.) and `LLM_PROVIDER=ollama`.
4. **Data Ingestion** (First-time or to sync data):
   ```bash
   npm run cli ingest
   ```
5. **Run the Next.js Dev Server**:
   ```bash
   npm run dev
   ```
   *The server runs on `http://localhost:7001`.*
6. **Optional - Run CLI Chat**:
   Interact directly in the terminal:
   ```bash
   npm run cli chat
   ```

---

## 2. Docker Execution

Run the app inside an isolated container using Groq as the cloud LLM provider.

### Steps
1. **Configure** `docker/.env.docker` with your API keys (`GROQ_API_KEY` is required).
2. **Build and start**:
   ```bash
   docker compose -f docker/docker-compose.yml up -d --build
   ```
3. **Verify**:
   ```bash
   docker ps    # should show digital-me as "Up (healthy)"
   ```
4. Open **http://localhost:7001** in your browser.
5. **CLI** (optional):
   ```bash
   docker exec -it digital-me npm run cli ingest
   docker exec -it digital-me npm run cli chat
   ```
6. **Stop**:
   ```bash
   docker compose -f docker/docker-compose.yml down
   ```

> See [`docker/README.md`](../docker/README.md) for full details, volume mounts, and troubleshooting.

---

## 3. Cloudflare Tunnel (public access)

Expose your Docker instance to the internet — no port forwarding or static IP needed.

1. Create a tunnel at [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) → **Networks** → **Tunnels**.
2. Put the tunnel token in `docker/.env.docker` as `TUNNEL_TOKEN` (never in `docker-compose.yml`, which is committed).
3. Add a public hostname in the Cloudflare dashboard:
   - **Subdomain**: e.g. `digital`
   - **Domain**: e.g. `rohitprasad.dev`
   - **Service URL**: `http://digital-me:7001` (use the Docker service name, **not** `localhost`)
4. Start with the tunnel profile:
   ```bash
   docker compose -f docker/docker-compose.yml --profile tunnel up -d
   ```

Your app is live at `https://digital.yourdomain.dev` 🚀

---

## 4. Replicas (scaling)

Scale the app horizontally:

```bash
docker compose -f docker/docker-compose.yml up -d --scale digital-me=3
```

> **Note:** Remove `container_name` and use a port range (e.g. `"7001-7003:7001"`) when scaling. The Cloudflare Tunnel auto-balances across replicas.

---

## 5. Termux Setup (Run on Android)

You can run the full Digital Me backend (API and Ollama) on an Android phone using Termux.

### Setup Steps
1. Install Termux (via F-Droid).
2. Install dependencies: `pkg install nodejs git ollama`
3. Run `ollama serve` and pull a lightweight model (e.g., `ollama pull llama3.2:1b`).
4. Clone the repository and `npm install`.
5. Optionally configure `LLM_PROVIDER=gemini` inside your `.env.local` to offload LLM compute to cloud, saving phone battery.
6. Start the server via `npm run dev`.
7. (Optional) Expose server globally using `cloudflared tunnel --url http://localhost:7001`.

---

---

## Going live

The public version is this container behind a tunnel, with Neon for storage and a cloud model provider, so nothing depends on a local Ollama.

1. In `docker/.env.docker` set `DATABASE_URL`, `LLM_PROVIDER=groq`, `GROQ_API_KEY`, `GEMINI_API_KEY` (embeddings and backup) and a long random `ADMIN_TOKEN`. The file is gitignored.
2. Build and start: `docker compose -f docker/docker-compose.yml up -d --build digital-me`
3. Health: `curl localhost:7001/api/health` should say `"status":"ok"`. `degraded` means the preferred provider is down or its key is wrong and a backup is answering; `down` returns 503.
4. Exposure: `npx tsx scripts/check_public.ts http://localhost:7001` must report no problems.
5. Start the tunnel, then run step 4 again against the public address.
6. Uptime: set the repository variable `LIVE_URL` and `.github/workflows/uptime.yml` checks the site every 30 minutes. GitHub emails you when it fails. If Cloudflare's bot check stops GitHub's requests, this only tells you whether the app can be reached; turn on Cloudflare's tunnel health notification as well, and run step 4 against the public address after each deploy.

An old container keeps running old code. Rebuild after every security fix, not only after features.

## When something goes wrong

| Problem | What happens | What to do |
|---|---|---|
| Preferred provider is down | The next provider with a key answers; health says `degraded` | Nothing urgent |
| All providers are down | Chat returns "busy, try again" (503), health `down` | Check keys and quotas |
| Database is down | Health `down` | Check Neon's status |
| Bad prompt variant | | Unset `PROMPT_VARIANT` and restart |
| Bad release | | Tag the running image before each deploy (`docker tag debugger612/digital-me:latest digital-me:previous`) and start that tag again |
| Bad embedding model | | `scripts/index_snapshot.ts restore <file> --apply`, put the old model name back, restart |

Before changing the embedding model, run `npx tsx -r dotenv/config scripts/index_snapshot.ts save dotenv_config_path=.env.local`. Vectors from two models can't be compared, so the vectors and the setting must change together.

