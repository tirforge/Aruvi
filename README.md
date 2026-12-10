# Aruvi

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/tirforge/Aruvi?include_prereleases)](https://github.com/tirforge/Aruvi/releases)
[![Stars](https://img.shields.io/github/stars/tirforge/Aruvi?style=social)](https://github.com/tirforge/Aruvi/stargazers)
![Platforms](https://img.shields.io/badge/platform-Web%20%7C%20Android%20%7C%20TV%20%7C%20Win%20%7C%20Linux-blue)

[**â–¶ Live demo**](https://movie.aaruvi.space) Â· [**â¬‡ Latest APKs**](https://github.com/tirforge/Aruvi/releases/latest) Â· [**â˜… Star on GitHub**](https://github.com/tirforge/Aruvi/stargazers)

Self-hosted media platform that streams your own files from a private Telegram channel
to the browser, Android phone, Android TV, and desktop â€” powered by multi-bot parallel
streaming with a two-tier (RAM + disk) cache.

<table>
  <tr>
    <td><img src="screenshots/home.jpg" alt="Home" width="280"/></td>
    <td><img src="screenshots/search.jpg" alt="Search" width="280"/></td>
  </tr>
  <tr>
    <td><img src="screenshots/movies.jpg" alt="Movies" width="280"/></td>
    <td><img src="screenshots/downloads.jpg" alt="Downloads" width="280"/></td>
  </tr>
</table>

```
aruvi/
â”œâ”€â”€ backend/      # FastAPI backend (streaming engine, Telegram bot, API, subtitles)
â”œâ”€â”€ frontend/     # React SPA (web player + file manager)
â”œâ”€â”€ android/      # Native Android / Android-TV app (Kotlin + Jetpack Compose)
â””â”€â”€ docs/         # Architecture, streaming, auth, data model, deployment guides
```

## Features

- Stream large media directly from your private Telegram channel to any device
- Multi-bot parallel chunk fetching with a **RAM hot cache + an 18 GB disk cache** (survives restarts)
- **Warm-on-add** â€” new uploads/grabs are cached before the first play, and "Continue watching" warms around your saved position
- Internet subtitle search + download (OpenSubtitles.com + keyless providers)
- Native clients: Android app (phone + TV) and Windows/Linux desktop apps
- **Branded share pages** â€” send a link, not a raw stream: watch in browser, open in the Aruvi app, or open in VLC
- Google Drive integration, thumbnails, continue-watching, folder management
- Cinematic **dark/light** web UI (repertory-cinema design) built for phones, laptops and TVs
- Android TV UI with focus feedback that survives "Remove animations", brand-correct Material 3 colors, and cards/grids built for the 10-foot experience
- Demo-friendly public rate limits (see [Sharing a Film](#sharing-a-film)) â€” no account needed to watch

## Web UI

Aruvi's web app is designed like a repertory cinema: ink and warm paper,
one projector-blue accent, a serif display face, and a full dark/light
theme switch. Below are real screens from the app.

<table>
  <tr>
    <td><img src="docs/demo-shots/home-dark.png" alt="Home â€” dark" width="420"/></td>
    <td><img src="docs/demo-shots/home-light.png" alt="Home â€” light" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Home â€” hero, continue watching, rows (dark)</em></td>
    <td align="center"><em>Home â€” the same layout in warm paper (light)</em></td>
  </tr>
  <tr>
    <td><img src="docs/demo-shots/files-grid-dark.png" alt="Library grid" width="420"/></td>
    <td><img src="docs/demo-shots/files-list-light.png" alt="Library list" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Library â€” poster grid</em></td>
    <td align="center"><em>Library â€” compact list</em></td>
  </tr>
  <tr>
    <td><img src="docs/demo-shots/search-light.png" alt="Search overlay" width="420"/></td>
    <td><img src="docs/demo-shots/grab-light.png" alt="Grab search" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Instant search overlay</em></td>
    <td align="center"><em>Grabber â€” find and import titles</em></td>
  </tr>
</table>

Shared films get the same design treatment, in dark and light, on desktop and phone:

<table>
  <tr>
    <td><img src="docs/demo-shots/watch-dark.png" alt="Shared film â€” dark" width="420"/></td>
    <td><img src="docs/demo-shots/watch-light.png" alt="Shared film â€” light" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Share page â€” dark</em></td>
    <td align="center"><em>Share page â€” light</em></td>
  </tr>
  <tr>
    <td><img src="docs/demo-shots/watch-mobile.png" alt="Shared film â€” mobile" width="420"/></td>
    <td><img src="docs/demo-shots/watch-player.png" alt="Browser player" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Share page â€” phone</em></td>
    <td align="center"><em>In-page browser player</em></td>
  </tr>
</table>

The full screen-by-screen design notes and gallery live in
[docs/ui-design.md](docs/ui-design.md). Design mockups (HTML + PNG) are in
[docs/design](docs/design).

## Sharing a Film

Every shared film gets a branded **watch page** instead of a bare video URL:

```
https://movie.aaruvi.space/w/<public_hash>
```

The page shows the still, title, duration and size, then offers three ways to
watch â€” no account needed:

| Option | What it does |
|--------|--------------|
| **Watch in browser** | Opens the full Aruvi player (same movi-player engine â€” MKV/HEVC included) |
| **Open in Aruvi app** | `aruvi://watch/<hash>` deep link into the Android phone/TV app |
| **Open in VLC** | `vlc://` on mobile; on desktop the direct stream link is copied for *Open Network Stream* |

The raw stream stays available at `/api/stream/s/<hash>` for VLC, mpv, Infuse
and direct downloads. `.../info` serves the page metadata and `.../poster` the
still. The owner can revoke the link at any time from the web context menu or
the Telegram bot (`Share` / `Unshare`).

| Endpoint | Purpose |
|----------|---------|
| `/w/<hash>` | Public branded watch page (HTML) |
| `/api/stream/s/<hash>/info` | Title, size, duration, poster/stream/watch URLs |
| `/api/stream/s/<hash>/poster` | Still image for the watch page |
| `/api/stream/s/<hash>` (`GET`, `HEAD`) | Ranged stream â€” VLC / browser player |

Both the public and authenticated streams answer `HEAD` with `Content-Length`
and `Accept-Ranges: bytes` â€” movi-player and browser `<video>` probe size before
issuing ranged GETs. See [docs/api.md](docs/api.md) for headers and range semantics.

**Limits for a shared demo:** `6000 requests/min` for the stream and
`1200 requests/min` for `info`/`poster`, keyed by the real client IP. This is
roughly 20+ full films per minute per IP â€” enough that a class or household
behind one NAT can watch at the same time, while still bounded against abuse.
The `HEAD` probe also warms the first chunk, so playback starts fast.

**Treat the hash as a password.** Anyone holding the link can watch without an
account. Unsharing sets `public_hash = NULL`, which instantly disables the watch
page, the poster/info endpoints and the raw stream. Sharing again mints a fresh
hash; the old link stops working.

## What's new in v4.0.0

- **Downloads crash fixed:** completing a download no longer crashes the app (stable item layout), and downloads now persist across restarts â€” completed files stay listed, interrupted ones resume as Paused
- **Downloads tab:** tap a completed card to play it in-app; the folder button opens your file manager at the file's location
- **Security hardening:** single-use web-login tickets, 8-character login codes, rate-limited debug endpoints, CSP/diag endpoints off by default, refresh-token limits, 24h access tokens, SSRF guard on subtitle downloads, `SERVER_HOST` honoured behind tunnels
- **Four APKs:** demo editions pre-pointed at the public demo server, self-host editions for your own server (see [APK editions](#apk-editions-v400))

[Full release notes â†’](https://github.com/tirforge/Aruvi/releases/tag/v4.0.0)

### APK editions (v4.0.0)

| File | For | Default server |
|---|---|---|
| `demo-apk-mobile.apk`, `demo-apk-tv.apk` | Trying the public demo instantly | `https://movie.aaruvi.space` |
| `aruvi-mobile.apk`, `aruvi-tv.apk` | Your own self-hosted server | Set at build time via the `ARUVI_SERVER_URL` env var (below); shipped builds fall back to `http://localhost:7680` â€” change it any time on the login screen's **Server Settings** |

Demo builds install side-by-side with self-host builds (separate package id,
labelled â€œAruvi Demoâ€); self-host builds update in place over v3.0.1.

## What's new in v3.0.1

- Public, branded watch pages with browser / app / VLC choices and app deep links (`aruvi://watch/...`)
- Public `HEAD` support so the web player can probe size before ranged playback
- TV UI refresh (cards, home, grids, gradient backdrop) and a focus-animation fix for boxes with "Remove animations" enabled
- Material 3 color roles corrected across TV and mobile â€” no baseline purple fallbacks
- 18 GB disk cache with warm-on-add and resume-position warming
- Hardened downloads (range-resume + foreground service), auth and token rotation

[Full release notes â†’](https://github.com/tirforge/Aruvi/releases/tag/v3.0.1)

## How It Works â€” You Bring Your Own Storage

Aruvi ships **no content**. Each deployment is fully self-hosted against *your own*
private Telegram channel:

1. **Create your storage** â€” make a private Telegram channel, set its ID in `.env`
2. **Add your files** â€” upload directly in Telegram or via the bot
3. **Stream anywhere** â€” web player, Android phone/tablet, Android TV, or the
   Windows/Linux desktop apps

Your server never talks to anyone else's instance â€” files live only in channels
you control.

## Why Aruvi vs. Jellyfin / Plex / plain Telegram

| | Aruvi | Jellyfin / Plex | Plain Telegram |
|---|---|---|---|
| Where files live | Your private Telegram channel | Your own disk/NAS | Telegram cloud |
| Storage cost | Use the storage you already have | Buy/manage disks | Free tier limits |
| First play | Cached ahead of the playhead | Depends on disk/transcode | Progressive, slow seeks |
| Share to a friend | One branded link, 3 ways to watch | Invite account or share server | Forward the file |
| Setup | One container or `python run.py` | Media server + library scan | Nothing to host, no player UI |

Aruvi is **not** a replacement for a library scanner: it's a fast, self-hosted
player for a Telegram-backed collection you already organize.

## Casting to Chromecast

The Android phone/tablet app can cast to Google Chromecast and Cast-enabled TVs
using the **default media receiver** (`DefaultCastOptionsProvider`). Casting is
Android-only â€” the web player and Android TV client stream directly and do not
expose a cast button.

**The one rule that makes or breaks casting:** the Chromecast device fetches the
video stream *directly* from whatever server URL the app is pointed at. The Cast
device is a separate piece of hardware on your network (or the internet) â€” it
**cannot** reach `localhost`, `127.0.0.1`, or a LAN-only IP like `192.168.x.x`.
If the app points at `http://localhost:7680`, discovery may still work but playback
will fail because the Cast device has no route to that address.

### For self-hosters: expose the server over a tunnel

To cast from your own deployment, the server URL must be reachable by the Cast
device. The easiest way is a public tunnel so the stream has a real, routable URL:

- **Cloudflare Tunnel** (recommended, free, no open ports):

  ```bash
  # Expose your backend (e.g. on :7680) at a public hostname
  cloudflared tunnel --url http://localhost:7680
  # â†’ https://movie.your-domain.tunnel.example.com
  ```

- Or any reverse proxy / port forward that gives you a public `https://` URL.

Then point the Android app at that public URL:

- **Android:** Settings â†’ Server URL â†’ `https://movie.your-domain.tunnel.example.com`

> The **demo** APKs ship with `https://movie.aaruvi.space` as the default
> server, which is already publicly reachable â€” casting works out of the box there.
> Self-host APKs bake whatever `ARUVI_SERVER_URL` was set to at build time.

### Permissions

On Android 12+ the app needs **Nearby devices** (and, on Android 10/11,
**Location**) permission to discover Cast devices over Wi-Fi. Grant it when
prompted; discovery will not find devices without it.

## Security & privacy

- Aruvi ships **no media** and makes no calls to anyone else's instance.
- Login codes are claimed in Telegram; refresh tokens rotate on every use and
  only their SHA-256 hashes are stored. Download tokens are bound to a `file_id`.
- Public share hashes are bearer secrets â€” see [Sharing a Film](#sharing-a-film).
- Never commit `.env`, `*.session`, `data/` or signing keys. Back up the release
  keystore separately; losing it means you cannot update the signed APK in place.
- Please report vulnerabilities privately via GitHub Security Advisories rather
  than a public issue.

## Quick Start

### 0. Docker (all-in-one, recommended)

```bash
cp .env.example .env          # fill in your Telegram credentials first
docker compose up -d --build
```
- Backend on `:7680` (override via `SERVER_PORT`)
- `./data` and `./session` bind-mounted for persistence

### 1. Backend (manual)

```bash
cd backend
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp ../.env.example .env        # .env lives in backend/ for manual; repo root for Docker (both work via load_dotenv)
# fill in: TELEGRAM_API_ID/HASH, TELEGRAM_BOT_TOKEN, TELEGRAM_STORAGE_CHANNEL_ID, AUTH_USERS
mkdir -p data session           # persisted: data/teleplay.db + data/.jwt_secret + session/*.session
python run.py
```
Web UI served from `backend/app/static` (prebuilt SPA bundle included).

> Windows / no `uvloop`: use `python run_nouvloop.py` instead (hardcodes `7680`). Requires Python **3.11+**.

### 2. Environment

Copy `.env.example` â†’ `.env` and fill in. Every cache/prefetch/concurrency knob is tunable â€” defaults match the live instance.

> **Newcomer? Get all IDs + session strings in one click:** [![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/tirforge/Aruvi) â€” click it â†’ wait 30s â†’ run `python scripts/setup_helper.py` â†’ follow prompts (phone â†’ code). It prints your `TELEGRAM_STORAGE_CHANNEL_ID` and `GRAB_GROUP_USERNAMES` + session strings. No local install needed.
> Or use the **web helper with input boxes:** https://aaruvi.space/setup.html â€” fill API_ID/HASH + channel IDs â†’ generate `.env` snippet instantly (session strings still via Codespaces).

<details>
<summary>Easiest copy-paste (Codespaces or local)</summary>

```bash
pip install telethon
python scripts/setup_helper.py
# Choose 3) Both â†’ enter API_ID/HASH (from https://my.telegram.org â†’ API development tools)
# â†’ phone (+91...) â†’ code â†’ 2FA if set
# Copies: GRAB_SESSION_STRINGS + all channel/group IDs (-100...) and usernames
```

Full step-by-step: [docs/grabber.md:2.1](docs/grabber.md).

</details>

#### Add your storage channel (required for local hosting)

This is the Telegram channel where **your own files** live. Aruvi only streams what you put there.

1. In Telegram, create a **new channel** (private recommended, e.g. `My Aruvi Storage`).
2. Add your bot (`@YourBot` from BotFather) as **admin** â€” give it `Post messages` permission.
3. Send any message to the channel, then forward it to [`@userinfobot`](https://t.me/userinfobot) â€” it replies with `ID: -100...`. Use that full `-100...` value.
   - Alt: forward to `@JsonDumpBot` or call `https://api.telegram.org/bot<token>/getUpdates` and read `chat.id`.
4. In `.env` set `TELEGRAM_STORAGE_CHANNEL_ID=-100...` (the `-100` prefix is required).
5. Restart the server (`python run.py` or `docker compose restart`).
6. Upload a test file to the channel â€” it should appear under `Home â†’ Your Files` within seconds. If not, check logs for `Channel access OK` (`grabber.log` or `docker logs`).

Tip: for the movie-grabber, set `GRAB_GROUP_USERNAMES=my_movie_group_1,my_group_2` (usernames only, no `t.me/`/`@`) â€” **requires a Telegram mobile account** (phone number â†’ user `GRAB_SESSION_STRINGS`, must join the groups). Full guide: [docs/grabber.md](docs/grabber.md).

### 3. Frontend (rebuild SPA)

```bash
cd frontend
npm install
npm run build      # outputs to ../backend/app/static
```

### 4. Android app

```bash
cd android
cp local.properties.example local.properties
./gradlew assembleMobileDebug   # phone/tablet
./gradlew assembleTvDebug       # Android TV
```

Two flavor dimensions: **device** (`mobile` / `tv`) Ã— **edition** (`demo` /
`selfhost`). The baked-in default server URL
(`BuildConfig.DEFAULT_SERVER_URL`) is chosen at build time:

- **demo** â€” `ARUVI_DEMO_SERVER_URL` env, else `https://movie.aaruvi.space`
- **selfhost** â€” `ARUVI_SERVER_URL` env (or `-PARUVI_SERVER_URL=...`), else the
  legacy `TELEGRAM_TV_SERVER_URL` from `local.properties`

```bash
# Your own server baked into a self-host release build (bash)
ARUVI_SERVER_URL=https://movie.your-domain.com ./gradlew assembleMobileSelfhostRelease assembleTvSelfhostRelease
```

```powershell
# PowerShell
$env:ARUVI_SERVER_URL = "https://movie.your-domain.com"
.\gradlew :app:assembleMobileSelfhostRelease :app:assembleTvSelfhostRelease
```

Users can override it in-app any time (login â†’ Server Settings, or Profile),
so an empty/blank baked URL still works out of the box.

---

## Architecture in 30 Seconds

```
â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”     â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”     â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
â”‚   Your TV    â”‚â”€â”€â”€â”€â–¶â”‚  Aruvi API   â”‚â”€â”€â”€â”€â–¶â”‚  Telegram Channel  â”‚
â”‚  / Browser   â”‚â—€â”€â”€â”€â”‚  (Port 7680) â”‚â—€â”€â”€â”€â”‚  (Your Storage)    â”‚
â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜     â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜     â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                            â”‚
                     â”Œâ”€â”€â”€â”€â”€â”€â”´â”€â”€â”€â”€â”€â”€â”
                     â”‚  Disk Cache â”‚
                     â”‚  /vcache/   â”‚  â† persists across restarts
                     â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

- **11 bots** (1 main + 10 helpers) download chunks in parallel
- **MTProto AES via [kuricrypt](https://github.com/kurigram-org/kuricrypt)** (Rust,
  pinned `0.1.2`) â€” upstream's pure-python fallback is ~2000Ã— slower, so it is
  pinned directly, not left to the `kurigram[fast]` extra
- **RAM cache**: 300 MB/video (instant replay)
- **Disk cache**: 18 GB total / 6 GB/video, 7-day TTL (survives restarts) â€” memory-mapped
  C B+tree ([LMDB](https://www.lmdb.tech/), ~8Ã— faster writes than SQLite)
- **Warm-on-add**: new uploads/grabs warm a 32 MiB head window immediately, then fill the
  rest of the film in the background; "Continue watching" warms around the saved position
- **Refresh tokens rotate** â€” replay attacks impossible
- **Download tokens bind to file_id** â€” prevents cross-user access

See [docs/architecture.md](docs/architecture.md) for the full simple explanation.

---

## Documentation

| Topic | File |
|-------|------|
| **Web UI design + demo screens** | [docs/ui-design.md](docs/ui-design.md) |
| Architecture (5 min) | [docs/architecture.md](docs/architecture.md) |
| API reference | [docs/api.md](docs/api.md) |
| Streaming engine | [docs/streaming.md](docs/streaming.md) |
| Auth & tokens | [docs/auth.md](docs/auth.md) |
| Database schema | [docs/data-model.md](docs/data-model.md) |
| Grabber (add groups) | [docs/grabber.md](docs/grabber.md) |
| Self-Hosting (Docker) | [Self-Host Guide](https://aaruvi.space/selfhost.html) / [docs/deployment.md](docs/deployment.md) |
| Testing | [docs/testing.md](docs/testing.md) |
| Deploy & runbook | [docs/deployment.md](docs/deployment.md) |
| Agent cheat sheet | [AGENTS.md](AGENTS.md) |

---

## Troubleshooting

| Symptom | Likely cause / fix |
|---------|--------------------|
| `401` on refresh / "session expired" | A rotated refresh token was replayed. Log in again; do not reuse the old token pair. |
| First play is slow | Cold cache â€” normal. The head window is warmed on add; "Continue watching" warms around your saved position. |
| Web player black with `HEAD 405` | You are behind a proxy that strips HEAD. Upgrade to v3.0.1+ or use the direct VLC link. |
| `429` on a shared link | Many viewers behind one NAT IP. Limits are per IP; wait a minute or expose through distinct egress. |
| Cast starts but no playback | The Cast device cannot reach the server URL. `localhost` / LAN-only addresses never work â€” see [Casting](#casting-to-chromecast). |
| New uploads not appearing | Bot is not admin of the storage channel, or `Channel access OK` is missing from logs. Check `TELEGRAM_STORAGE_CHANNEL_ID` (must start `-100`). |
| Cache disappears after restart | `DISK_CACHE_DIR` is not persisted. Bind-mount `./data` (Docker) and never delete LMDB files while the server runs. |
| Login code lost after leaving for Telegram | Fixed in v3.0.1 â€” the pending code persists and polling resumes. Update the app. |

---

## Contributing

```bash
# backend
cd backend && python -m compileall -q app && python -m pytest tests -q
# frontend
cd frontend && npm ci && npx tsc --noEmit && npx eslint . --max-warnings 0 && npm run build
# Android (JDK 17 + Android SDK)
cd android && ./gradlew :app:assembleMobileDebug :app:assembleTvDebug
```

- Keep commits focused; describe *why*, not just *what*.
- Run the checks above before opening a PR â€” CI will run the same ones.
- Never commit secrets, session files, database files or signing keys.
- Look for `good first issue` labels if you want a starting point.

---

## Key Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `TELEGRAM_API_ID` | â€” | Telegram app API ID |
| `TELEGRAM_API_HASH` | â€” | Telegram app API hash |
| `TELEGRAM_BOT_TOKEN` | â€” | Main bot token from BotFather |
| `TELEGRAM_HELPER_BOT_TOKENS` | *empty* | 10 helper bots for parallel fetching |
| `TELEGRAM_STORAGE_CHANNEL_ID` | â€” | Channel where media is stored (requires bot as admin, `-100...` via `@userinfobot`) |
| `AUTH_USERS` | â€” | Comma-separated Telegram user IDs allowed to log in (via `@userinfobot`; checked in `bot.py`) |
| `ADMIN_IDS` | â€” | Telegram IDs with `/api/admin/*` access |
| `DATABASE_URL` | SQLite (`./data/teleplay.db`) | PostgreSQL supported (`postgresql+asyncpg://...`) â€” WAL+NORMAL, needs `data/` writable |
| `JWT_SECRET` | auto-generated â†’ `data/.jwt_secret` (`0600`) | Set explicitly for multi-replica; else auto-generated once and persisted so restarts don't log everyone out |
| `SERVER_PORT` | `7680` | HTTP port (Docker; manual without `.env` defaults 24696) |
| `WEB_BASE_URL` | `http://localhost:7680` | Public base URL |
| `STREAM_RAM_PER_VIDEO_MB` | `300` | RAM hot cache per video |
| `STREAM_INFLIGHT_MB` | `200` | Backpressure cap per stream |
| `STREAM_PREFETCH_AHEAD_MB` | `192` | Prefetch ahead of playhead |
| `STREAM_START_PARALLEL` | `8` | Bots racing the first 8 MiB (fast first frame) |
| `STREAM_PREROLL_HEAD_BYTES` | `8388608` | Hover/boot pre-roll window (8 MiB) |
| `STREAM_NEW_WARM_HEAD_BYTES` | `33554432` | Head window warmed for a newly added film (32 MiB) |
| `DISK_CACHE_DIR` | `./data/vcache` | Disk cache location (LMDB) |
| `DISK_CACHE_TTL` | `604800` | Disk expiry (s) after last activity (7 days) |
| `DISK_CACHE_MAX_BYTES` | 18 GB | Total disk tier cap |
| `DISK_CACHE_PER_VIDEO_BYTES` | 6 GB | Per-video disk cap |
| `OPENSUBTITLES_API_KEY` | *empty* | Enables OpenSubtitles.com |
| `DEBUG_PASSWORD` | *empty* | For `/diag/*` endpoints |
| `GRAB_GROUP_USERNAMES` | *empty* | Comma-separated source group usernames (see [docs/grabber.md](docs/grabber.md)) |
| `GRAB_BOT_USERNAMES` | *empty* | Bots per group, positional (empty = auto-detect) |
| `GRAB_SESSION_STRINGS` | *empty* | user sessions for parallel grabber fetching |
| `GRAB_KEEP_MESSAGES` | `0` | `1` = keep search/bot messages (stops "disappearing" deletions) |

Full list in `.env.example`.

---

## Credits

Built on the shoulders of [TelePlay](https://github.com/subinps/TelePlay) and [MoviPlayer](https://github.com/mrujjwalg/movi-player). Aruvi started as a fork and grew into its own thing with a rewritten backend, multi-user auth, desktop apps, and heavy reliability work. Huge thanks to those maintainers.

---

## Star Aruvi â­

If Aruvi replaced a subscription or made your TV worth turning on, a star on
GitHub is the easiest way to help others find it â€” and the best way to say thanks:

[**â˜… Star on GitHub**](https://github.com/tirforge/Aruvi/stargazers) Â· [**Discuss r/selfhosted**](https://www.reddit.com/r/selfhosted/) Â· [**Live demo**](https://movie.aaruvi.space)

---

## License

MIT