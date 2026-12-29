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

Build the app on a computer and run only the finished server on the phone. The model and the database stay in the cloud, so the phone needs internet access but does little work.

Don't run `npm run dev` or `npm run build` in Termux: `next.config.ts` reads the network interfaces, which Android 11+ usually blocks, and Next.js's native build tools are unreliable there. A local Ollama model is too slow on most phones.

> The build was tested in a Linux ARM container with these Android limits simulated, not on a physical phone.

### 1. Build on the computer

You need Docker, on an ARM machine such as an Apple Silicon Mac. From the project folder:

```bash
mkdir -p ~/phone && git archive HEAD | docker run -i --rm -v ~/phone:/out node:22-bookworm bash -c 'mkdir /app && tar x -C /app && cd /app && npm ci && npm run build && cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/ && tar czf /out/digital-me-arm64.tgz -C .next/standalone .'
```

This builds the last commit, so commit your changes first.

Copy the settings from `docker/.env.docker` (see "Going live" for what it needs). Leave out the tunnel token, or the phone can start taking the live site's traffic:

```bash
(umask 077; grep -v '^TUNNEL_TOKEN=' docker/.env.docker > ~/phone/.env.phone)
```

### 2. Prepare the phone

Install **Termux** and **Termux:Boot** from F-Droid, not the Play Store. Then in Termux:

```bash
pkg update && pkg install nodejs-lts openssh
passwd   # choose a password for the copy below
sshd
```

### 3. Copy the files from the computer

Replace `PHONE_IP` with the address in the phone's Wi-Fi settings:

```bash
scp -P 8022 -r ~/phone/digital-me-arm64.tgz ~/phone/.env.phone workspace PHONE_IP:
```

### 4. Install and start on the phone

```bash
mkdir -p ~/digital-me ~/.termux/boot
tar xzf ~/digital-me-arm64.tgz -C ~/digital-me
cp -r ~/workspace ~/digital-me/

cat > ~/.termux/boot/digital-me.sh <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
cd ~/digital-me
while true; do
  HOSTNAME=0.0.0.0 PORT=7001 node --env-file=$HOME/.env.phone server.js >> ~/digital-me.log 2>&1
  sleep 5
done
EOF
chmod +x ~/.termux/boot/digital-me.sh
~/.termux/boot/digital-me.sh &
```

Open `http://localhost:7001` on the phone, or `http://PHONE_IP:7001` from the same Wi-Fi. `/api/health` should say `"status":"ok"`. Logs are in `~/digital-me.log`.

### 5. Keep it running

- Set Termux and Termux:Boot to unrestricted battery use. On OnePlus and Oppo, also turn off deep and advanced optimization for both.
- Open Termux:Boot once, and the server starts by itself after a reboot.
- Reserve the phone's IP address in your router.
- If Termux stops with "signal 9", Android is killing its background processes. On Android 14+, turn on "Disable child process restrictions" in Developer options. Android 12 and 13 need an `adb` command instead.

### Limits

- Run `npm run cli ingest` on the computer. With the same `DATABASE_URL`, the phone sees the new data. PDF uploads on the phone are untested.
- Voice questions work at `localhost` on the phone. Browsers block the microphone at `http://PHONE_IP`.
- MCP servers in `workspace/mcp.json` that point to folders on the computer won't start on the phone.
- Use it on a trusted network only: over plain HTTP, the admin token travels unencrypted.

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

