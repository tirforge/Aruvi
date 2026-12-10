# Installation & Self-Hosting Guide

This page answers the three questions every new user asks: **how do I host this, where do the files live, and what do I need?** It is the beginner step-by-step companion to the [README](../README.md) Quick Start, [deployment.md](deployment.md) (runbook), and [grabber.md](grabber.md) (optional movie search groups).

## 1. What Aruvi is, and what you need

Aruvi ships **no content**. You bring your own storage: a private Telegram channel that you own, where your files live. Your server streams those files to the web, Android, Android TV, and desktop apps. Nothing is uploaded to, or served from, anyone else's instance.

Before you start, you need:

- [ ] **A Telegram account** (for the API credentials below, and to log in to your own server)
- [ ] **API id + API hash** from [my.telegram.org](https://my.telegram.org) → **API development tools** → create an app (title `Aruvi`, platform `Other`). Copy `api_id` (numbers only) and `api_hash`.
- [ ] **A bot from BotFather**: message [@BotFather](https://t.me/BotFather) → `/newbot` → copy the bot token. This is your main bot (`TELEGRAM_BOT_TOKEN`).
- [ ] **A private Telegram channel** for storage (step 6 below). Aruvi only streams what you put in this channel.
- [ ] **Your numeric Telegram user ID** for `AUTH_USERS`: forward any message to [@userinfobot](https://t.me/userinfobot) → it replies with your ID.
- [ ] **Disk space**: at least 2 GB free for the cache to start. By default the disk cache can grow to 18 GB total / 6 GB per video (7-day TTL); lower `DISK_CACHE_MAX_BYTES` in `.env` on a small VPS (see section 5).
- [ ] **One open port**: `7680` (override with `SERVER_PORT`). That is the only port the server needs. If you expose it through a tunnel or reverse proxy, the proxy talks to this port (section 8).

Optional, but recommended: up to 10 extra helper bots from BotFather (`TELEGRAM_HELPER_BOT_TOKENS`). Together with the main bot they fetch stream chunks in parallel — this is what makes large files play fast. Aruvi runs with just the main bot, but first play will be slower.

> **How hosting works, in one line:** one container (or one Python process) listening on port 7680, reading `.env` next to it, keeping its database, cache and Telegram sessions in `data/` and `session/` so they survive restarts. See [architecture.md](architecture.md) for the full picture.

## 2. Option A -- Docker (recommended)

Docker builds the frontend and backend in one image and persists your data
in `./data` and `./session` on the host. You need Docker with the Compose
plugin installed.

```bash
# 1. Copy the example env file and fill in your values (section 5)
cp .env.example .env

# 2. Build and start in the background
docker compose up -d --build
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp`.

Fill at least these in `.env` before starting (details in section 5):

```bash
TELEGRAM_API_ID=your_api_id
TELEGRAM_API_HASH=your_api_hash
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_STORAGE_CHANNEL_ID=-1001234567890
AUTH_USERS=your_telegram_id
```

Verify it is up:

```bash
curl -sf http://localhost:7680/health && echo OK
docker logs -f aruvi-backend   # look for "Application startup complete"
```

Then open **http://localhost:7680** in a browser. The container is named
`aruvi-backend`, restarts unless stopped, and has a health check on
`/health` every 30 seconds.

Where things live in Docker:

| Host path | Container path | Contents |
|-----------|---------------|----------|
| `./data/` | `/app/data` | `teleplay.db` (SQLite, unless Postgres), `.jwt_secret`, `vcache/` (disk cache) |
| `./session/` | `/app/session` | Telegram `.session` files (gitignored) |
| `./.env` | via `env_file` | all settings and secrets |

Everyday commands:

```bash
docker compose logs -f          # follow logs (Ctrl+C to stop following)
docker compose restart          # restart after changing .env
docker compose up -d --build    # rebuild + restart (after git pull, section 9)
docker compose down             # stop and remove the container (data/ and session/ stay)
```

Note: Docker reads `.env` from the **repo root**. For the manual option it
lives in `backend/` instead — the backend finds it either way.

## 3. Option B -- Manual backend (no Docker)

You need **Python 3.11+**. The web UI is prebuilt and served from
`backend/app/static`, so you do not need Node unless you want to rebuild the
frontend (section 7).

```bash
cd backend
python -m venv venv && source venv/bin/activate      # Linux/macOS
# Windows PowerShell instead:  python -m venv venv ; .\venv\Scripts\Activate.ps1
pip install -r requirements.txt
cp ../.env.example .env        # manual installs keep .env in backend/
# ...fill in the required variables (section 5), including SERVER_PORT=7680
mkdir -p data session          # Windows: mkdir data ; mkdir session
python run.py
```

What gets created under `backend/`:

| Path | Contents |
|------|----------|
| `data/teleplay.db` | SQLite database (unless `DATABASE_URL` points to Postgres) |
| `data/.jwt_secret` | auto-generated JWT secret, created once (0600) |
| `data/vcache/` | disk cache (`DISK_CACHE_DIR`, default `./data/vcache`) |
| `session/*.session` | Telegram session files — never commit these |

Windows note: just use `python run.py` — `uvloop` is excluded/unavailable
on Windows and `run.py` already falls back to the default event loop.
`run_nouvloop.py` is a Linux-only fallback (it loads `libc.so.6` unguarded
and crashes on Windows) and hardcodes port **7680**, so do not use it on
Windows. Set `SERVER_PORT=7680` in `backend/.env` to use the standard port.

Stop the server with Ctrl+C. To run it in the background on Linux, use your
usual service manager (systemd, pm2, etc.) running `python run.py` from
`backend/` — see [deployment.md](deployment.md) for the live runbook.

## 4. Option C -- Get your IDs and session strings without installing anything

If you are stuck collecting API credentials, channel IDs, or grabber session strings, use the setup helper. It runs in GitHub Codespaces in your browser, or locally if you already have Python:

1. Open the repo on GitHub → **Code → Create codespace on main**, or use the
   Codespaces badge in the [README](../README.md). Wait ~30 seconds.
2. In the terminal:

   ```bash
   pip install telethon
   python scripts/setup_helper.py
   ```

3. Enter your API id/hash (from my.telegram.org), choose `3) Both`, then follow the prompts: phone number (`+91...` format) → login code sent to your Telegram app → 2FA password if you have one.
4. It prints your session string(s) and lists all your channels/groups with their `-100...` IDs and usernames. Copy `TELEGRAM_STORAGE_CHANNEL_ID` and `GRAB_GROUP_USERNAMES` into your `.env`.

There is also a **web helper with input boxes** at <https://aaruvi.space/setup.html>: fill API id/hash + channel IDs and it generates an `.env` snippet instantly. Session strings for the grabber still come from Codespaces or the script above — full steps in [grabber.md](grabber.md) section 2.1-2.3.

> **Security warning — session strings are passwords.** A session string is a full login to your Telegram account, without needing a code again. Never share it, never paste it into a public chat/issue, and never commit it. `.env` is gitignored, so it stays local — keep it that way. If a string leaks, go to Telegram **Settings → Devices** and terminate that session, then generate a new one. The helper script stores nothing; it only prints to your terminal.

## 5. Environment variables -- required vs optional

Copy `.env.example` to `.env` (repo root for Docker, `backend/` for manual) and fill in. Only the Telegram block and `AUTH_USERS` are truly required — everything else has a working default. Every variable below is listed in [`.env.example`](../.env.example); do not invent new ones.

### Required

| Variable | Where to get it |
|----------|-----------------|
| `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` | my.telegram.org → API development tools |
| `TELEGRAM_BOT_TOKEN` | [@BotFather](https://t.me/BotFather) → `/newbot` |
| `TELEGRAM_STORAGE_CHANNEL_ID` | your private storage channel ID, `-100...` via @userinfobot (section 6) |
| `AUTH_USERS` | your numeric user ID via @userinfobot (comma-separated if several people) |

### Recommended / auth & server

| Variable | Purpose |
|----------|---------|
| `ADMIN_IDS` | Telegram IDs with `/api/admin/*` access (usually same as `AUTH_USERS`) |
| `JWT_SECRET` | `openssl rand -hex 32`. Optional: if unset, one is auto-generated to `data/.jwt_secret` (0600) and reused across restarts |
| `SERVER_PORT` | HTTP port (default 7680) |
| `SERVER_HOST` | Bind address. Set `127.0.0.1` behind a tunnel so the origin port is not directly reachable (section 8) |
| `WEB_BASE_URL` | Public base URL of your deployment, e.g. `https://movie.your-domain.com`. Default `http://localhost:7680` — change it when you expose the server publicly |
| `DEBUG_PASSWORD` | Enables `/api/diag/*` diagnostic endpoints. Leave empty unless you need diagnostics; if set, use a long random value |

### Optional features

| Variable | Purpose |
|----------|---------|
| `TELEGRAM_HELPER_BOT_TOKENS` | Comma-separated tokens of up to 10 helper bots for parallel fetching (11 bots total with the main bot). Each helper must be an admin of the storage channel |
| `TELEGRAM_BOT_SESSION_STRINGS` | Bot session strings, comma-separated (alternative/extra bot sessions) |
| `DATABASE_URL` | PostgreSQL, e.g. `postgresql+asyncpg://user:pass@host:5432/postgres`. Unset = SQLite at `./data/teleplay.db` |
| `GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET` / `GDRIVE_REDIRECT_URI` | Google Drive integration. Redirect URI default shape: `http://localhost:7680/api/gdrive/auth/callback` |
| `OPENSUBTITLES_API_KEY` (+ optional username/password) | OpenSubtitles.com search/download (free tier: key alone enables it, 5 downloads/day). Keyless providers (`podnapisi,tvsubtitles,addic7ed` in `SUBTITLE_PROVIDERS`) work without a key |
| `SUBTITLE_LANGUAGES` | Default subtitle language(s), comma-separated, e.g. `en` |
| `GRAB_GROUP_USERNAMES` | Movie-grabber source groups (usernames only, no `@`, no `t.me/`) — see [grabber.md](grabber.md) |
| `GRAB_BOT_USERNAMES` | Bots per group, positional (empty entry = auto-detect) |
| `GRAB_SESSION_STRINGS` | User-account session strings for the grabber (one per number/group recommended) — generates via section 4 |
| `GRAB_KEEP_MESSAGES` | `1` = keep grabber search/bot messages in the group (no "deleted message" clutter) |

### Cache & streaming tuning (defaults are fine for most people)

`DISK_CACHE_MAX_BYTES` (default 18 GB), `DISK_CACHE_PER_VIDEO_BYTES`
(6 GB), `DISK_CACHE_TTL` (7 days), `STREAM_RAM_PER_VIDEO_MB` and friends
are documented with live-tuned defaults in `.env.example`. On a ~1 GB VPS,
keep the shipped smaller RAM values; on a bigger box you can raise them.
Lower `DISK_CACHE_MAX_BYTES` if disk space is tight — the cache simply
evicts least-recently-used entries.

## 6. Add your storage channel (step by step)

This channel is your library. Aruvi only streams files you put there.

1. In Telegram, create a **new channel** (private recommended, e.g.
   `My Aruvi Storage`).
2. Add your bot (@YourBot from BotFather) as **admin**: channel info ->
   **Administrators → Add admin** → select your bot → enable
   **Post messages**. Do the same for each helper bot if you use them.
3. Send any message to the channel, then forward it to
   [@userinfobot](https://t.me/userinfobot). It replies with `ID: -100...`.
   Use that full `-100...` value (the prefix is required — not `@username`,
   not a `t.me/` link).
   - Alt: forward to `@JsonDumpBot`, or open
     `https://api.telegram.org/bot<your_bot_token>/getUpdates` and read
     `chat.id`.
4. In `.env` set `TELEGRAM_STORAGE_CHANNEL_ID=-100...` and restart
   (`docker compose restart` or restart `python run.py`).
5. Upload a test file to the channel. It should appear under
   **Home → Your Files** within seconds.
6. Confirm in the logs: look for **`Channel access OK`** (e.g.
   `docker compose logs backend`, or `grabber.log` on the live runbook
   setup). If it is missing, the bot is not admin or the ID is wrong --
   see section 9.

Tip: from now on, just upload files to this channel in Telegram (or grab
them — see [grabber.md](grabber.md)). New uploads are warmed into the cache
automatically, so the first play is fast.

## 7. Frontend rebuild and Android APKs (optional)

### Frontend

A prebuilt SPA bundle is included in `backend/app/static` and served by the
backend, and the Docker image rebuilds it automatically. Only rebuild if
you changed frontend code:

```bash
cd frontend
npm install
npm run build      # outputs to ../backend/app/static
```

Then restart the backend / rebuild the container.

### Android APKs

There are four build flavors: **device** (`mobile` / `tv`) x **edition**
(`demo` / `selfhost`). Demo builds point at the public demo server
(`https://movie.aaruvi.space`); self-host builds point at your server.

```bash
cd android
cp local.properties.example local.properties
./gradlew assembleMobileDebug   # phone/tablet
./gradlew assembleTvDebug       # Android TV
```

Two flavor dimensions, and the baked-in default server URL
(`BuildConfig.DEFAULT_SERVER_URL`) is chosen at build time:

- **demo** — from `ARUVI_DEMO_SERVER_URL` env, else `https://movie.aaruvi.space`
- **selfhost** — from `ARUVI_SERVER_URL` env (or `-PARUVI_SERVER_URL=...`),
  else the legacy `TELEGRAM_TV_SERVER_URL` from `local.properties`

```bash
# Your own server baked into a self-host release build (bash)
ARUVI_SERVER_URL=https://movie.your-domain.com ./gradlew assembleMobileSelfhostRelease assembleTvSelfhostRelease
```

```powershell
# PowerShell
$env:ARUVI_SERVER_URL = "https://movie.your-domain.com"
.\gradlew :app:assembleMobileSelfhostRelease :app:assembleTvSelfhostRelease
```

Users can override the server any time in-app (login screen → **Server
Settings**, or Profile), so a blank baked URL still works. Full edition
table: [CHANGELOG APK editions](CHANGELOG.md#apk-editions-400).

## 8. Exposing your server publicly (your own domain)

On your own network, `http://localhost:7680` is enough. To watch from
outside — or to cast (see the warning in 8.6) — give the server a public
HTTPS URL on **your own domain** (for example `movie.example.com`). Pick
one method:

| Method | Open ports? | Domain needed? | Best for |
|--------|-------------|----------------|----------|
| **Cloudflare Tunnel** | None | Yes, on Cloudflare DNS | Most people — free HTTPS, no router/firewall changes |
| **Nginx reverse proxy** | 80 + 443 on your VPS | Yes, DNS pointed at your VPS | You already run a VPS web server |
| Caddy / Traefik proxy | 80 + 443 | Yes | Automatic HTTPS without certbot steps |

Whichever method you pick, the same three things must happen: **(1)** the
domain resolves to your server, **(2)** `.env` knows the public URL, and
**(3)** the app is pointed at the public URL (steps 8.2 and 8.5).

### 8.1 Point your domain at the server (DNS)

You need a domain (any registrar) and a **subdomain** for Aruvi, e.g.
`movie` on `example.com` → `movie.example.com`.

- **Cloudflare Tunnel:** no A record needed. In the Cloudflare dashboard
  (step 8.3) you bind a **Public Hostname** (`movie.example.com`) to your
  tunnel — Cloudflare creates the DNS entry for you. Your domain's DNS must
  be hosted on Cloudflare (free plan is fine) for this.
- **Nginx on a VPS:** create an **A record** at your DNS provider:
  name `movie`, value = your VPS **public IPv4 address**, TTL auto/300.
  Add `www` as a CNAME to `movie` only if you want it. Wait for DNS
  propagation (usually a few minutes), then check from your machine:
  `nslookup movie.example.com` should print your VPS IP.
  - On Cloudflare DNS specifically: leave the proxy **grey-cloud (DNS
    only)** if nginx + certbot terminates HTTPS on the VPS itself. Turn it
    orange (proxied) only if you use an Origin Certificate / Cloudflare
    SSL mode *Full (strict)* instead of certbot.

### 8.2 Add the public URL in `.env` (server side)

```bash
# .env — your public URL, exactly as users/apps will reach it (no trailing slash)
WEB_BASE_URL=https://movie.example.com
SERVER_PORT=7680
```

- Manual / host install behind a tunnel or local nginx: also set
  `SERVER_HOST=127.0.0.1` so port 7680 is **not** reachable directly from
  the internet, bypassing your tunnel/proxy protections. The tunnel and a
  same-host nginx both connect via localhost, so they still work.
- **Docker caveat:** do *not* set `SERVER_HOST=127.0.0.1` inside the
  container — Docker's published port reaches the container's network IP,
  and a loopback bind breaks it. Instead, to keep the published port
  private on the host, override the port mapping in a compose override
  file (`docker-compose.override.yml`):
  ```yaml
  services:
    backend:
      ports:
        - "127.0.0.1:7680:7680"
  ```
- Apply and restart: `docker compose restart` (Docker) or restart
  `python run.py` (manual). `.env` changes never apply without a restart.

### 8.3 Cloudflare Tunnel (recommended)

**Quick test tunnel (no domain, URL changes every run):**

```bash
cloudflared tunnel --url http://localhost:7680
# -> prints a https://*.trycloudflare.com URL — fine for a one-off test,
#    NOT for your app's saved server URL (it changes on every restart)
```

**Named tunnel with your domain — dashboard method (easiest):**

1. Cloudflare dashboard → **Zero Trust → Networks → Cloudflare Tunnel →
   Create a tunnel**. Name it (e.g. `aruvi`), platform **Linux/Debian**
   (or your OS), and run the install command it shows on the host that
   runs Aruvi — this installs `cloudflared` as a service.
2. Still in the tunnel's settings → **Public Hostname → Add a public
   hostname**: subdomain `movie`, domain `example.com`, path *(leave
   blank)*, service type **HTTP**, URL `localhost:7680`.
3. Save. Cloudflare creates the DNS record and TLS for
   `https://movie.example.com` automatically. The connector service
   restarts with the machine, so the tunnel survives reboots.

**Named tunnel — CLI method (same result, config file):**

```bash
cloudflared tunnel login
cloudflared tunnel create aruvi
cloudflared tunnel route dns aruvi movie.example.com
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: <tunnel-uuid-from-create-output>
credentials-file: /home/<you>/.cloudflared/<tunnel-uuid>.json
ingress:
  - hostname: movie.example.com
    service: http://localhost:7680
  - service: http_status:404
```

```bash
cloudflared tunnel run aruvi          # test in the foreground first
sudo cloudflared service install      # then run it as a service (auto-start)
```

Treat the tunnel credentials file/token like a password — it never goes
in git. With Docker, `cloudflared` runs on the **host** and reaches the
published `localhost:7680` port, so no compose changes are needed.

### 8.4 Nginx reverse proxy (own VPS + domain)

Use this if Aruvi runs on a VPS you already administer and DNS (8.1)
points `movie.example.com` at it. Install nginx, then create
`/etc/nginx/sites-available/aruvi`:

```nginx
server {
    listen 80;
    server_name movie.example.com;

    location / {
        proxy_pass http://127.0.0.1:7680;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Streaming: never buffer video/range responses, and allow long plays
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        client_max_body_size 0;
    }
}
```

Why these matter: `proxy_buffering off` is essential — buffering delays
the first frame, stores streamed chunks on disk, and stalls seeks.
The long timeouts keep 3-hour films from being cut mid-play. `HEAD`
requests pass through by default — never strip them (see 8.6).

Enable, test, reload, then get HTTPS:

```bash
sudo ln -s /etc/nginx/sites-available/aruvi /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d movie.example.com   # Let's Encrypt cert + auto HTTPS redirect
sudo certbot renew --dry-run                # verify auto-renewal works
```

Notes:

- Docker on the same host: nginx proxies to the published
  `127.0.0.1:7680:7680` (see the override in 8.2). If nginx runs in a
  *container* instead, put both in one compose network and proxy to
  `aruvi-backend:7680`, and don't publish Aruvi's 7680 on the host at all.
- **Caddy alternative** (automatic HTTPS, no certbot): a one-line
  `Caddyfile` — `movie.example.com { reverse_proxy 127.0.0.1:7680 }` —
  then `sudo systemctl reload caddy`. Streaming works out of the box.

### 8.5 Add the domain as the server URL in the app

The server URL is whatever the **app** connects to — it must be the
public `https://` domain, with no path and no trailing slash:

- **Already-installed APK (no rebuild):** on the login screen open
  **Server Settings** (gear icon), or after login go to **Profile → Server
  URL**, set `https://movie.example.com`, save, and log in again. This
  works for the self-host APKs on phone/tablet and TV alike.
- **Bake it into a self-host APK build** (so fresh installs default to
  your domain; full flavor reference in section 7):

  ```bash
  # bash
  ARUVI_SERVER_URL=https://movie.example.com ./gradlew assembleMobileSelfhostRelease assembleTvSelfhostRelease
  ```
  ```powershell
  # PowerShell
  $env:ARUVI_SERVER_URL = "https://movie.example.com"
  .\gradlew :app:assembleMobileSelfhostRelease :app:assembleTvSelfhostRelease
  ```
- The demo APKs default to the public demo server; users can still
  override the URL in-app as above to point them at your domain.

### 8.6 Verify end-to-end, and the Chromecast warning

Run these from a network that is **not** your server's LAN (phone on
mobile data is the honest test):

```bash
curl -I https://movie.example.com/health   # expect HTTP 200
curl -I https://movie.example.com/         # expect HTTP 200 — a 405 here means your proxy strips HEAD
```

Then open `https://movie.example.com` in a browser (web UI loads), play
a film and seek, and confirm playback in the app with the domain set.

| Symptom | Likely cause |
|---------|--------------|
| `502 Bad Gateway` | Tunnel connector down, or nginx up but backend down — check `docker compose ps` / `cloudflared` service status |
| `405` on `/` | Proxy strips `HEAD` — fix the proxy config (8.4); the web player probes size with `HEAD` and shows a black player |
| Domain doesn't resolve | DNS A record missing/wrong IP (8.1), or propagation still pending |
| Works on LAN, fails outside | DNS points at a LAN IP, or router hairpin/port issue — tunnel method (8.3) avoids this entirely |
| Certificate warning | nginx without certbot yet (8.4), or Cloudflare SSL mode mismatched with a grey-cloud record |

> **Chromecast warning:** the Cast device fetches the stream *directly* from
> the server URL in the app. `localhost`, `127.0.0.1`, and LAN-only IPs
> (`192.168.x.x`) can never work for casting — discovery may succeed but
> playback fails. Casting needs a publicly routable URL (tunnel or reverse
> proxy above). See the README "Casting to Chromecast" section.

## 9. Updating, backup, and troubleshooting

### Updating

Docker:

```bash
docker compose down
git pull
docker compose up -d --build     # rebuilds frontend + backend
curl -sf http://localhost:7680/health && echo OK
```

Manual:

```bash
git pull
cd backend && pip install -r requirements.txt
# restart python run.py
```

Back up first (below), especially `data/` and `session/`. The container
keeps your `./data` and `./session` bind mounts across rebuilds — updates
never touch them.

### Backup

| What | Why | Where it is |
|------|-----|-------------|
| `.env` | all credentials and settings | repo root (Docker) or `backend/` (manual) |
| `data/teleplay.db` | SQLite library/auth state (skip if using Postgres `DATABASE_URL`) | `./data/` |
| `data/.jwt_secret` | keeps everyone logged in across restarts (or set `JWT_SECRET` explicitly instead) | `./data/` |
| `data/vcache/` | disk cache — regenerable, backup optional | `./data/vcache/` |
| `session/*.session` | Telegram bot/user sessions. **Never delete these casually** — treat a deliberate reset as a last resort (see [deployment.md](deployment.md)), then restart | `./session/` |
| Android release keystore | signing key for APK updates; losing it means you cannot update a signed APK in place. Store it outside the repo, backed up separately | your machine, not the repo |

### Troubleshooting

| Symptom | Likely cause / fix |
|---------|--------------------|
| `401` on refresh / "session expired" | A rotated refresh token was replayed (tokens rotate on every use). Just log in again; never reuse an old token pair |
| Channel files not appearing | Bot is not admin of the storage channel, or `TELEGRAM_STORAGE_CHANNEL_ID` is wrong (must start `-100`). Check logs for `Channel access OK` (section 6) |
| Bots won't connect | Bad token in `.env` (main or helper), or no network egress. Fix the token, `docker compose restart`, watch `docker compose logs` |
| Port 7680 already in use | Another process/container owns it. Stop it (`docker compose down`, or find the process with `ss -ltnp` / `lsof -i :7680` on Linux, `netstat -ano` on Windows), or set a different `SERVER_PORT` in `.env` and update your proxy/tunnel target |
| Slow first play | Cold cache — normal. New uploads/grabs warm a head window on add, and "Continue watching" warms around your saved position; the second play is fast |
| Web player black, `HEAD 405` in logs | Proxy strips `HEAD` requests (section 8). Fix the proxy, or use the direct VLC link |
| Cache gone after restart | `DISK_CACHE_DIR` is not persisted. With Docker, make sure `./data` is bind-mounted (it is, by default in `docker-compose.yml`) |
| Cast starts but no playback | Cast device cannot reach the server URL. `localhost`/LAN IPs never work — expose a public URL (section 8) |
| Grabber: `not a member` / no results | The grabber user account must join the group first. See [grabber.md](grabber.md) section 4 |
| `sqlite3.OperationalError: locked` | Two backend processes running at once. Stop the duplicate; run only one instance against the same `data/` |

More runbook detail (log greps, health checks, cache clearing):
[deployment.md](deployment.md).

## 10. Security checklist

- **Never commit** `.env`, `*.session`, `data/`, session strings, or signing
  keys. They are gitignored — keep it that way, and double-check before
  pushing a fork.
- **Treat a share link hash as a password.** Anyone holding
  `/w/<public_hash>` can watch without an account. Unshare to mint a fresh
  hash and kill the old link instantly (see README "Sharing a Film").
- **Session strings = full Telegram logins.** Never share them; if one
  leaks, terminate it in Telegram Settings → Devices and regenerate
  (section 4).
- **`DEBUG_PASSWORD`**: leave unset in normal use. If you set it for
  diagnostics, use a long random value and remove it afterwards --
  `/api/diag/*` endpoints are powerful.
- **`JWT_SECRET`**: set it explicitly (or keep the auto-generated
  `data/.jwt_secret` backed up) so restarts do not log everyone out.
- **Bind locally behind a tunnel**: `SERVER_HOST=127.0.0.1` when using
  Cloudflare Tunnel, so port 7680 is not directly reachable (section 8).
- **Only list trusted people in `AUTH_USERS`**. Anyone in that list can log
  in to your server.
- Report vulnerabilities privately (GitHub Security Advisories), not in a
  public issue.

---

Next steps: [README](../README.md) (features and Quick Start) |
[deployment.md](deployment.md) (runbook) |
[grabber.md](grabber.md) (movie groups) |
[architecture.md](architecture.md) (how it works)
