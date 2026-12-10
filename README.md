# Aruvi

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/tirforge/Aruvi?include_prereleases)](https://github.com/tirforge/Aruvi/releases)
[![Stars](https://img.shields.io/github/stars/tirforge/Aruvi?style=social)](https://github.com/tirforge/Aruvi/stargazers)
![Platforms](https://img.shields.io/badge/platform-Web%20%7C%20Android%20%7C%20TV%20%7C%20Win%20%7C%20Linux-blue)

[**Live demo**](https://movie.aaruvi.space) | [**Latest APKs**](https://github.com/tirforge/Aruvi/releases/latest) | [**Star on GitHub**](https://github.com/tirforge/Aruvi/stargazers)

Self-hosted media platform that streams **your own files** from a private
Telegram channel to the browser, Android phone, Android TV, and desktop --
powered by multi-bot parallel streaming with a two-tier (RAM + disk) cache.

> **New to hosting Aruvi?** Start with the step-by-step
> **[Installation & Self-Hosting Guide](docs/installation.md)** — what you
> need, Docker / manual / Codespaces options, the storage-channel setup,
> exposing your server publicly, backup and troubleshooting.

```text
aruvi/
├── backend/      # FastAPI backend (streaming engine, Telegram bot, API, subtitles)
├── frontend/     # React SPA (web player + file manager)
├── android/      # Native Android / Android-TV app (Kotlin + Jetpack Compose)
└── docs/         # Installation, architecture, streaming, auth, data model, deployment
```

## Features

- Stream large media directly from your private Telegram channel to any device
- Multi-bot parallel chunk fetching (1 main + up to 10 helper bots) with a
  **RAM hot tier + an 18 GB disk cache** (survives restarts, 7-day TTL)
- **Warm-on-add** — new uploads/grabs are cached before the first play, and
  "Continue watching" warms around your saved position instead of byte 0
- Internet subtitle search + download (OpenSubtitles.com + keyless providers)
- Native clients: Android app (phone + TV) and Windows/Linux desktop apps,
  plus Chromecast casting from the Android phone/tablet app
- **Branded share pages** — send a link, not a raw stream: watch in browser,
  open in the Aruvi app, or open in VLC (see [Sharing a Film](#sharing-a-film))
- Movie grabber: search your connected Telegram groups and import a match
  into your library (see [docs/grabber.md](docs/grabber.md))
- Google Drive integration, thumbnails, continue-watching, folder management
- Cinematic **dark/light** web UI (repertory-cinema design) for phones,
  laptops and TVs; Android TV UI in Material 3 with an Agrave Pro display font
- Demo-friendly public rate limits on shared links — no account needed to watch

## Web UI

Aruvi's web app is designed like a repertory cinema: ink and warm paper, one
projector-blue accent, a serif display face, and a full dark/light theme
switch.

<table>
  <tr>
    <td><img src="docs/demo-shots/home-dark.png" alt="Home - dark" width="420"/></td>
    <td><img src="docs/demo-shots/home-light.png" alt="Home - light" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Home - hero, continue watching, rows (dark)</em></td>
    <td align="center"><em>Home - the same layout in warm paper (light)</em></td>
  </tr>
  <tr>
    <td><img src="docs/demo-shots/files-grid-dark.png" alt="Library grid" width="420"/></td>
    <td><img src="docs/demo-shots/files-list-light.png" alt="Library list" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Library - poster grid</em></td>
    <td align="center"><em>Library - compact list</em></td>
  </tr>
  <tr>
    <td><img src="docs/demo-shots/search-light.png" alt="Search overlay" width="420"/></td>
    <td><img src="docs/demo-shots/grab-light.png" alt="Grab search" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Instant search overlay</em></td>
    <td align="center"><em>Grabber - find and import titles</em></td>
  </tr>
</table>

Shared films get the same design treatment, in dark and light, on desktop and phone:

<table>
  <tr>
    <td><img src="docs/demo-shots/watch-dark.png" alt="Shared film - dark" width="420"/></td>
    <td><img src="docs/demo-shots/watch-light.png" alt="Shared film - light" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Share page - dark</em></td>
    <td align="center"><em>Share page - light</em></td>
  </tr>
  <tr>
    <td><img src="docs/demo-shots/watch-mobile.png" alt="Shared film - mobile" width="420"/></td>
    <td><img src="docs/demo-shots/watch-player.png" alt="Browser player" width="420"/></td>
  </tr>
  <tr>
    <td align="center"><em>Share page - phone</em></td>
    <td align="center"><em>In-page browser player</em></td>
  </tr>
</table>

Full screen-by-screen design notes live in [docs/ui-design.md](docs/ui-design.md);
design mockups (HTML + PNG) are in [docs/design](docs/design).

## Installation & hosting

**Full guide: [docs/installation.md](docs/installation.md)** — prerequisites,
all three install options, environment variables, storage-channel setup,
public exposure, updates, backup and troubleshooting. The short version:

### Option A -- Docker (recommended)

```bash
cp .env.example .env          # fill in your Telegram credentials first
docker compose up -d --build
```

- Backend + web UI on `:7680` (override via `SERVER_PORT`)
- `./data` and `./session` bind-mounted for persistence
- Verify: `curl http://localhost:7680/health` then open `http://localhost:7680`

### Option B -- Manual backend

```bash
cd backend
python -m venv venv && source venv/bin/activate    # Windows: .\venv\Scripts\Activate.ps1
pip install -r requirements.txt                    # Python 3.11+
cp ../.env.example .env                            # manual installs keep .env in backend/
mkdir -p data session                              # persisted: data/teleplay.db + session/*.session
python run.py
```

The web UI is served from the prebuilt SPA bundle in `backend/app/static`;
rebuild it only if you change frontend code (`cd frontend && npm run build`).
On Windows just use `python run.py` — uvloop is excluded on Windows and
`run.py` falls back automatically.

### Option C -- Get your IDs in the browser (beginners)

No local install needed to collect credentials, channel IDs and session
strings: open the repo in GitHub Codespaces and run
`python scripts/setup_helper.py`, or use the
[web helper](https://aaruvi.space/setup.html). See
[docs/installation.md](docs/installation.md#4-option-c----get-your-ids-and-session-strings-without-installing-anything).

### Android app

```bash
cd android
cp local.properties.example local.properties
./gradlew assembleMobileDebug   # phone/tablet
./gradlew assembleTvDebug       # Android TV
```

Two flavor dimensions: **device** (`mobile` / `tv`) x **edition**
(`demo` / `selfhost`). The baked-in default server URL
(`BuildConfig.DEFAULT_SERVER_URL`) is chosen at build time:

- **demo** — `ARUVI_DEMO_SERVER_URL` env, else `https://movie.aaruvi.space`
- **selfhost** — `ARUVI_SERVER_URL` env (or `-PARUVI_SERVER_URL=...`), else the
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

Users can override it in-app at any time (login → Server Settings, or
Profile), so an empty baked URL still works out of the box.

## How it works -- you bring your own storage

Aruvi ships **no content**. Each deployment is fully self-hosted against
*your own* private Telegram channel:

1. **Create your storage** — make a private Telegram channel, set its ID in `.env`
2. **Add your files** — upload directly in Telegram or via the bot
3. **Stream anywhere** — web player, Android phone/tablet, Android TV, or
   the Windows/Linux desktop apps

Your server never talks to anyone else's instance — files live only in
channels you control. Step-by-step channel setup:
[docs/installation.md](docs/installation.md#6-add-your-storage-channel-step-by-step).

## Why Aruvi vs. Jellyfin / Plex / plain Telegram

| | Aruvi | Jellyfin / Plex | Plain Telegram |
|---|---|---|---|
| Where files live | Your private Telegram channel | Your own disk/NAS | Telegram cloud |
| Storage cost | Use the storage you already have | Buy/manage disks | Free tier limits |
| First play | Cached ahead of the playhead | Depends on disk/transcode | Progressive, slow seeks |
| Share to a friend | One branded link, 3 ways to watch | Invite account or share server | Forward the file |
| Setup | One container or `python run.py` | Media server + library scan | Nothing to host, no player UI |

Aruvi is **not** a replacement for a library scanner: it's a fast,
self-hosted player for a Telegram-backed collection you already organize.

## Architecture in 30 seconds

```text
Your TV / Browser --(port 7680)--> Aruvi API (FastAPI) --> Your Telegram channel
                                        |
                                        +--> RAM cache (hot, per-video)
                                        +--> Disk cache /vcache/ (LMDB, survives restarts)
```

- **11 bots** (1 main + 10 helpers) download chunks in parallel
- **MTProto AES via [kuricrypt](https://github.com/kurigram-org/kuricrypt)**
  (Rust, pinned `0.1.2`) — upstream's pure-python fallback is ~2000x slower,
  so it is pinned directly, not left to the `kurigram[fast]` extra
- **RAM cache**: 300 MB/video code default (`.env.example` ships 64 MB tuned
  for ~1 GB VPSes — see [Key Configuration](#key-configuration))
- **Disk cache**: 18 GB total / 6 GB per video, 7-day TTL — memory-mapped
  C B+tree ([LMDB](https://www.lmdb.tech/))
- **Warm-on-add**: new uploads/grabs warm a head window immediately, then fill
  the rest of the film in the background; "Continue watching" warms around
  the saved position
- **Refresh tokens rotate** — replay attacks impossible (24h access tokens)
- **Download tokens bind to file_id** — prevents cross-user access

See [docs/architecture.md](docs/architecture.md) for the full explanation.

## Sharing a Film

Every shared film gets a branded **watch page** instead of a bare video URL:

```text
https://movie.aaruvi.space/w/<public_hash>
```

The page shows the still, title, duration and size, then offers three ways
to watch — no account needed:

| Option | What it does |
|--------|--------------|
| **Watch in browser** | Opens the full Aruvi player (same movi-player engine — MKV/HEVC included) |
| **Open in Aruvi app** | `aruvi://watch/<hash>` deep link into the Android phone/TV app |
| **Open in VLC** | `vlc://` on mobile; on desktop the direct stream link is copied for *Open Network Stream* |

The raw stream stays available at `/api/stream/s/<hash>` for VLC, mpv,
Infuse and direct downloads. `.../info` serves the page metadata and
`.../poster` the still. The owner can revoke the link at any time from the
web context menu or the Telegram bot (`Share` / `Unshare`).

| Endpoint | Purpose |
|----------|---------|
| `/w/<hash>` | Public branded watch page (HTML) |
| `/api/stream/s/<hash>/info` | Title, size, duration, poster/stream/watch URLs |
| `/api/stream/s/<hash>/poster` | Still image for the watch page |
| `/api/stream/s/<hash>` (`GET`, `HEAD`) | Ranged stream — VLC / browser player |

Both the public and authenticated streams answer `HEAD` with
`Content-Length` and `Accept-Ranges: bytes` — players probe size before
issuing ranged GETs. See [docs/api.md](docs/api.md) for headers and range semantics.

**Limits for a shared demo:** `6000 requests/min` for the stream and
`1200 requests/min` for `info`/`poster`, keyed by the real client IP. This
is roughly 20+ full films per minute per IP — enough that a class or
household behind one NAT can watch at the same time, while still bounded
against abuse. The `HEAD` probe also warms the first chunk, so playback
starts fast.

**Treat the hash as a password.** Anyone holding the link can watch without
an account. Unsharing sets `public_hash = NULL`, which instantly disables
the watch page, the poster/info endpoints and the raw stream. Sharing
again mints a fresh hash; the old link stops working.

## Casting to Chromecast

The Android phone/tablet app can cast to Google Chromecast and
Cast-enabled TVs using the **default media receiver**
(`DefaultCastOptionsProvider`). Casting is Android-only — the web player
and Android TV client stream directly and do not expose a cast button.

**The one rule that makes or breaks casting:** the Chromecast device
fetches the video stream *directly* from whatever server URL the app is
pointed at. It **cannot** reach `localhost`, `127.0.0.1`, or a LAN-only IP
like `192.168.x.x`. To cast from your own deployment, expose the server at
a public `https://` URL (Cloudflare Tunnel or a reverse proxy — see
[docs/installation.md](docs/installation.md#8-exposing-your-server-publicly))
and point the Android app at it. The demo APKs already default to the
publicly reachable demo server, so casting works out of the box there.

On Android 12+ the app needs the **Nearby devices** permission (Location
on Android 10/11) to discover Cast devices.

## What's new

### On main (post-v4.0.0, unreleased)

- **Slim web player:** movi-player ships as a slim build (separate
  `movi.wasm`, ~60% less JS to parse) for faster first frame in the browser
- **Web hardening:** CSP allowlist for the player font, immutable caching
  for hashed assets, `HEAD` support on the SPA shell, bot deep-links accept
  the new 8-character login codes
- **Bot profiles:** stored Telegram profile names refresh on interaction
  (no more stale `@Unknown` placeholder)

### v4.0.0

- **Downloads crash fixed:** completing a download no longer crashes the
  app (stable item layout), and downloads now persist across restarts --
  completed files stay listed, interrupted ones resume as Paused
- **Downloads tab:** tap a completed card to play it in-app; the folder
  button opens your file manager at the file's location
- **Security hardening:** single-use web-login tickets, 8-character login
  codes, rate-limited debug endpoints, CSP/diag endpoints off by default,
  refresh-token limits, 24h access tokens, SSRF guard on subtitle
  downloads, `SERVER_HOST` honoured behind tunnels
- **Four APKs:** demo editions pre-pointed at the public demo server,
  self-host editions for your own server (below)

[Full v4.0.0 release notes](https://github.com/tirforge/Aruvi/releases/tag/v4.0.0)

#### APK editions (v4.0.0)

| File | For | Default server |
|---|---|---|
| `demo-apk-mobile.apk`, `demo-apk-tv.apk` | Trying the public demo instantly | `https://movie.aaruvi.space` |
| `aruvi-mobile.apk`, `aruvi-tv.apk` | Your own self-hosted server | Set at build time via the `ARUVI_SERVER_URL` env var; shipped builds fall back to `http://localhost:7680` — change it any time in-app under **Server Settings** |

Demo builds install side-by-side with self-host builds (separate package
id, labelled "Aruvi Demo"); self-host builds update in place over v3.0.1.

### v3.0.1

Public branded watch pages, TV UI refresh, Material 3 color corrections,
18 GB disk cache with warm-on-add. [Full release notes](https://github.com/tirforge/Aruvi/releases/tag/v3.0.1)

## Security & privacy

- Aruvi ships **no media** and makes no calls to anyone else's instance.
- Login codes are claimed in Telegram; refresh tokens rotate on every use
  and only their SHA-256 hashes are stored. Access tokens live 24 hours.
  Download tokens are bound to a `file_id`.
- Public share hashes are bearer secrets — see [Sharing a Film](#sharing-a-film).
- Never commit `.env`, `*.session`, `data/` or signing keys. Back up the
  release keystore separately; losing it means you cannot update the
  signed APK in place.
- Please report vulnerabilities privately via GitHub Security Advisories
  rather than a public issue — see [SECURITY.md](SECURITY.md).

## Documentation

| Topic | File |
|-------|------|
| **Installation & self-hosting (start here)** | [docs/installation.md](docs/installation.md) |
| **Configuration (env vars)** | [docs/configuration.md](docs/configuration.md) |
| **Troubleshooting** | [docs/troubleshooting.md](docs/troubleshooting.md) |
| **Web UI design + demo screens** | [docs/ui-design.md](docs/ui-design.md) |
| **Mobile web & slim player** | [docs/mobile-web.md](docs/mobile-web.md) |
| **Mobile web & slim player** | [docs/mobile-web.md](docs/mobile-web.md) |
| Architecture (5 min) | [docs/architecture.md](docs/architecture.md) |
| API reference | [docs/api.md](docs/api.md) |
| Streaming engine | [docs/streaming.md](docs/streaming.md) |
| Auth & tokens | [docs/auth.md](docs/auth.md) |
| Database schema | [docs/data-model.md](docs/data-model.md) |
| Grabber (add groups) | [docs/grabber.md](docs/grabber.md) |
| Deploy & runbook | [docs/deployment.md](docs/deployment.md) |
| Testing | [docs/testing.md](docs/testing.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
| Security policy | [SECURITY.md](SECURITY.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Agent cheat sheet | [AGENTS.md](AGENTS.md) |
| AI agent context (repo map + invariants) | [AI_CONTEXT.md](AI_CONTEXT.md) |

## Troubleshooting

Full table (plus updates/backup): [docs/installation.md](docs/installation.md#9-updating-backup-and-troubleshooting).

| Symptom | Likely cause / fix |
|---------|--------------------|
| `401` on refresh / "session expired" | A rotated refresh token was replayed. Log in again; do not reuse the old token pair. |
| First play is slow | Cold cache — normal. New uploads/grabs warm a head window on add; "Continue watching" warms around your saved position. |
| Web player black with `HEAD 405` | Your proxy strips HEAD. Pass HEAD through, upgrade to v3.0.1+, or use the direct VLC link. |
| `429` on a shared link | Many viewers behind one NAT IP. Limits are per IP; wait a minute or expose through distinct egress. |
| Cast starts but no playback | The Cast device cannot reach the server URL. `localhost` / LAN-only addresses never work — see [Casting](#casting-to-chromecast). |
| New uploads not appearing | Bot is not admin of the storage channel, or `Channel access OK` is missing from logs. Check `TELEGRAM_STORAGE_CHANNEL_ID` (must start `-100`). |
| Cache disappears after restart | `DISK_CACHE_DIR` is not persisted. Bind-mount `./data` (Docker) and never delete LMDB files while the server runs. |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full dev setup. Short version:

```bash
# backend
cd backend && python -m compileall -q app && python -m pytest tests -q
# frontend
cd frontend && npm ci && npx tsc --noEmit && npx eslint . --max-warnings 0 && npm run build
# Android (JDK 17 + Android SDK)
cd android && ./gradlew :app:assembleMobileDebug :app:assembleTvDebug
```

- Keep commits focused; describe *why*, not just *what*.
- Run the checks above before opening a PR — CI will run the same ones.
- Never commit secrets, session files, database files or signing keys.

## Key Configuration

> **Two sets of defaults exist.** "Code default" is what the server uses
> when a variable is unset. The shipped `.env.example` overrides several
> streaming values with smaller **live-tuned** numbers sized for a ~1 GB
> VPS (the code defaults can OOM such a machine). Copying `.env.example`
> verbatim gives you the live-tuned column.

| Variable | Code default | `.env.example` | Purpose |
|----------|--------------|----------------|---------|
| `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` | — | — | Telegram app credentials |
| `TELEGRAM_BOT_TOKEN` | — | — | Main bot token from BotFather |
| `TELEGRAM_HELPER_BOT_TOKENS` | *empty* | *empty* | Up to 10 helper bots for parallel fetching |
| `TELEGRAM_STORAGE_CHANNEL_ID` | — | — | Channel where media is stored (`-100...`, bot must be admin) |
| `AUTH_USERS` | — | — | Comma-separated Telegram user IDs allowed to log in |
| `ADMIN_IDS` | — | — | Telegram IDs with `/api/admin/*` access |
| `DATABASE_URL` | SQLite (`./data/teleplay.db`) | *unset* | PostgreSQL supported (`postgresql+asyncpg://...`) |
| `JWT_SECRET` | auto-generated → `data/.jwt_secret` | *unset* | Set explicitly for multi-replica; else persisted across restarts |
| `SERVER_PORT` | `7680` (`run.py`/Docker) | `7680` | HTTP port (manual entrypoint default is 24696 without `.env`) |
| `SERVER_HOST` | `0.0.0.0` | *unset* | Set `127.0.0.1` behind a tunnel so the origin is not directly reachable |
| `WEB_BASE_URL` | `http://localhost:7680` | `http://localhost:7680` | Public base URL of your deployment |
| `STREAM_RAM_PER_VIDEO_MB` | `300` | `64` | RAM hot cache per video |
| `STREAM_INFLIGHT_MB` | `200` | `48` | Backpressure cap per stream |
| `STREAM_PREFETCH_AHEAD_MB` | `192` | `80` | Prefetch ahead of playhead |
| `STREAM_START_PARALLEL` | `3` | `8` | Bots racing the first range (fast first frame) |
| `STREAM_PREROLL_HEAD_BYTES` | `3145728` (3 MiB) | `8388608` (8 MiB) | Hover/boot pre-roll window |
| `STREAM_NEW_WARM_HEAD_BYTES` | `8388608` (8 MiB) | `33554432` (32 MiB) | Head window warmed for a newly added film |
| `DISK_CACHE_DIR` | `./data/vcache` | `./data/vcache` | Disk cache location (LMDB) |
| `DISK_CACHE_TTL` | `604800` | `604800` | Disk expiry (s) after last activity (7 days) |
| `DISK_CACHE_MAX_BYTES` | 18 GB | 18 GB | Total disk tier cap |
| `DISK_CACHE_PER_VIDEO_BYTES` | 6 GB | 6 GB | Per-video disk cap |
| `OPENSUBTITLES_API_KEY` | *empty* | *empty* | Enables OpenSubtitles.com (keyless providers work without it) |
| `DEBUG_PASSWORD` | *empty* | *empty* | Enables `/api/diag/*` diagnostic endpoints |
| `GRAB_GROUP_USERNAMES` | *empty* | *empty* | Source group usernames for the grabber ([docs/grabber.md](docs/grabber.md)) |
| `GRAB_SESSION_STRINGS` | *empty* | *empty* | User sessions for parallel grabber fetching |

Full list with tuning guidance in [`.env.example`](.env.example) and
[docs/installation.md](docs/installation.md#5-environment-variables----required-vs-optional).

## Credits

Built on the shoulders of [TelePlay](https://github.com/subinps/TelePlay)
and [MoviPlayer](https://github.com/mrujjwalg/movi-player). Aruvi started
as a fork and grew into its own thing with a rewritten backend, multi-user
auth, desktop apps, and heavy reliability work. Huge thanks to those
maintainers.

## License

MIT
