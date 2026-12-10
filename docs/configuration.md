# Configuration reference

This page is the complete `.env` reference for Aruvi: every variable shipped in
[`.env.example`](../.env.example), what it does, and how the code default differs
from the value the example file ships. For install steps see
[installation.md](installation.md); for day-to-day operations see
[deployment.md](deployment.md).

Two value sets appear throughout this page, and they are **not** the same:

- **Code default** - what the backend uses when a variable is unset, read from
  `backend/app/config.py`, `backend/app/streaming.py`, and `backend/app/disk_cache.py`.
- **`.env.example`** - the live-tuned values copied in when you copy the example
  file. These are deliberately smaller for a ~1 GB VPS. Copying `.env.example`
  does not give you the code defaults for the tuning knobs marked below.

## Where `.env` lives, and applying changes

| Setup | `.env` location |
|-------|-----------------|
| Docker | repo root: `./.env` (passed via `env_file` in `docker-compose.yml`) |
| Manual `python run.py` | `backend/.env` (copy with `cp ../.env.example .env` from `backend/`) |

The backend finds `.env` either way via `load_dotenv`, but keep exactly one
source of truth per setup and keep it out of version control. See
[installation.md section 2](installation.md#2-option-a--docker-recommended) and
[section 3](installation.md#3-option-b--manual-backend-no-docker).

**Restart after every `.env` change.** There is no hot reload:

```bash
docker compose restart        # Docker
# manual: stop run.py with Ctrl+C, then start it again with: python run.py
```

> **Warning - what is irreplaceable:** the disk cache (`data/vcache/`) is
> derived data and is regenerable - deleting it only forces a cold re-download
> from Telegram. `session/*.session`, `.env` itself, and the database
> (`data/teleplay.db` for SQLite, or your PostgreSQL database when
> `DATABASE_URL` is set) are **not** regenerable. Back those three up; treat
> the cache as disposable. See the backup table in
> [installation.md section 9](installation.md#9-updating-backup-and-troubleshooting).

On Windows use `python run.py` (Python 3.11+). `uvloop` is excluded on
Windows and `run.py` falls back to the default event loop automatically.
`backend/run_nouvloop.py` is a Linux-only fallback and crashes on Windows
(it loads `libc.so.6` unguarded) - do not use it there.

## Required variables

Only the Telegram block and `AUTH_USERS` are truly required to boot. Everything
else has a working default.

| Variable | Purpose | Where to get it |
|----------|---------|-----------------|
| `TELEGRAM_API_ID` | Telegram API id (numbers only) | my.telegram.org, API development tools |
| `TELEGRAM_API_HASH` | Telegram API hash for the same app | my.telegram.org, API development tools |
| `TELEGRAM_BOT_TOKEN` | Main bot token (uploads, streaming clients) | @BotFather, `/newbot` |
| `TELEGRAM_STORAGE_CHANNEL_ID` | Private storage channel numeric ID, must keep the `-100` prefix, for example `-1001234567890`. Not an `@username` and not a `t.me` link | Forward a channel message to @userinfobot, or the web helper in [installation.md section 4](installation.md#4-option-c--get-your-ids-and-session-strings-without-installing-anything) |
| `AUTH_USERS` | Comma-separated numeric Telegram user IDs allowed to log in | @userinfobot - forward any message to it |

Optional at boot but normally set in the same pass:

| Variable | Purpose |
|----------|---------|
| `ADMIN_IDS` | Comma-separated Telegram IDs with `/api/admin/*` access. Usually the same list as `AUTH_USERS` |
| `TELEGRAM_HELPER_BOT_TOKENS` | Comma-separated tokens for up to 10 helper bots (11 bots total with the main bot) for parallel chunk fetching. Every helper must be an admin of the storage channel |
| `TELEGRAM_BOT_SESSION_STRINGS` | Comma-separated bot session strings, alternative or extra bot sessions. A session string is a full login - never share or commit it |

## Server and auth variables

| Variable | Code default | `.env.example` | Purpose |
|----------|--------------|----------------|---------|
| `SERVER_PORT` | `24696` when no `.env` is present at all (manual no-`.env` fallback in `config.py`) | `7680` | HTTP port. Docker and the shipped example use 7680; a bare manual run without `.env` listens on 24696, which is the usual source of "connection refused on 7680" confusion |
| `SERVER_HOST` | `0.0.0.0` | commented `# SERVER_HOST=127.0.0.1` | Bind address. Behind a Cloudflare Tunnel set `127.0.0.1` so the origin port is not directly reachable, bypassing the tunnel's protections |
| `WEB_BASE_URL` | - | `http://localhost:7680` | Public base URL of the web app (your domain or tunnel). Change it when exposing the server publicly; the Android app defaults to `http://localhost:7680` |
| `JWT_SECRET` | auto-generated, see below | instruction in a comment (`openssl rand -hex 32`) | Signing secret for access and refresh tokens. Set explicitly so sessions survive restarts and multi-process setups |
| `JWT_EXPIRY_MINUTES` | `1440` (24 h access tokens) | commented `# JWT_EXPIRY_MINUTES=1440` | Access-token lifetime in minutes. Refresh tokens rotate on every use and are the long-lived credential; the server stores only a SHA-256 hash of each refresh token, and replaying an old one yields `401` |
| `DATABASE_URL` | SQLite at `./data/teleplay.db` | commented Postgres example | Set `postgresql+asyncpg://user:pass@host:5432/postgres` for PostgreSQL. Unset means the SQLite file under `data/` |
| `CORS_ALLOW_LOCALHOST` | `false` | commented | Dev only: allow credentialed CORS from Vite dev servers on `localhost:3000`/`5173`. Leave unset in production |
| `SETUP_PASSWORD` | unset - the `/api/setup/*` onboarding endpoints return `503` | commented `# SETUP_PASSWORD=` | Enables the setup/onboarding endpoints. Leave unset in production unless you are onboarding |
| `DEBUG_PASSWORD` | unset - `/api/diag/*` endpoints disabled | commented `# DEBUG_PASSWORD=` | Enables diagnostic endpoints such as `/api/diag/stream` and `/api/debug`. Use a long random value (the code warns below 16 characters; 32+ is recommended) and remove it when not debugging |

### `JWT_SECRET` auto-generation

When `JWT_SECRET` is not set, the backend generates one **once** and persists
it to `data/.jwt_secret` with `0600` permissions on POSIX systems, then reuses
that file across restarts - so restarts do not log everyone out, as long as
`data/` persists (it is bind-mounted in Docker by default). If that file is
unwritable, the code falls back to a fresh per-process secret and sessions
invalidate on restart; the log warns in both cases. Set `JWT_SECRET`
explicitly (`openssl rand -hex 32`) for multi-replica deployments, where each
replica must share one secret.

## Streaming and cache tuning

The streaming engine has two tiers: a small RAM hot cache (lost on restart)
and an LMDB-backed disk cache (persists, 7-day TTL after last use). The disk
tier is the authoritative big cache; RAM only holds the hottest chunks.

| Variable | Code default | `.env.example` | Purpose |
|----------|--------------|----------------|---------|
| `STREAM_RAM_PER_VIDEO_MB` | `300` | `64` | Per-video RAM hot-cache cap in MB. The shipped `64` is sized for a ~1 GB VPS; the code default `300` can OOM that machine with concurrent streams |
| `STREAM_INFLIGHT_MB` | `200` | `48` | In-flight / backpressure cap per stream in MB. Permits are acquired only on successful chunk delivery |
| `STREAM_PREFETCH_AHEAD_MB` | `192` | `80` | How far ahead of the playhead the prefetcher silently downloads, in MB |
| `STREAM_BATCH_SIZE` | `10` | `10` | Chunks (1 MB each) per Telegram read batch |
| `STREAM_MAX_CONCURRENT` | `4` | `4` | Max concurrent stream workers |
| `STREAM_PREFETCH_CONCURRENCY` | `3` | `2` | Bots used for ahead-prefetching |
| `STREAM_PREFETCH_MAX_STREAMS` | `6` | `6` | Stop prefetching past this many concurrent active streams |
| `STREAM_START_PARALLEL` | `3` (clamped to 1-8) | `8` | Bots racing the first range so playback starts fast |
| `STREAM_START_HEDGE` | `1` (clamped to 1-3) | `2` | Extra hedge runners for the first chunk only. Note `0` does **not** turn hedging off - the code clamps the minimum to 1 |
| `STREAM_PREROLL_HEAD_BYTES` | `3145728` (3 MiB) | `8388608` (8 MiB) | Hover/boot pre-roll window: the first range is already on disk |
| `STREAM_PREROLL_TAIL_BYTES` | `1048576` (1 MiB) | `1048576` | Pre-roll tail window (MKV cue tables, MP4 `moov` boxes live at the end) |
| `STREAM_PREROLL_STARTUP_COUNT` | `6` | `3` | Startup pre-rolls for the most recent films |
| `STREAM_WARM_PARALLEL` | `4` (clamped 1-8) | `4` | Parallel workers used by hover, resume, and new-file warm paths, each on its own bot |
| `STREAM_NEW_WARM_HEAD_BYTES` | `33554432` (32 MiB) | `33554432` | Head window warmed for a newly uploaded or grabbed film, so its first play is fast |
| `STREAM_MEDIA_BG_INFLIGHT` | `2` (clamped 1-8) | `4` | Background (disk-warm) `GetFile` permits, kept separate from live traffic so warmers cannot starve viewers |
| `TELEGRAM_WARM_PRIMARY_BOTS` | `4` (clamped 1-10) | `8` | Bots whose media sessions are warmed at boot. Align with `STREAM_START_PARALLEL` |
| `STREAM_BATCH_TIMEOUT_S` | `30` | `30` | Wall-clock budget per batch in seconds |
| `STREAM_BATCH_STALL_S` | `15` | `15` | Abort a batch if no progress for this long, in seconds |
| `STREAM_CHUNK_TIMEOUT_S` | `15` | `15` | Single-chunk fetch budget in seconds |
| `STREAM_SEM_WAIT_TIMEOUT_S` | `10` | `10` | Queue-wait budget behind a busy bot, in seconds |
| `TELEGRAM_CLIENT_CONCURRENCY` | `8` | `8` | Per-bot pipelined fetch concurrency |
| `STREAM_MEM_PRESSURE_RATIO` | `0.6` | commented `0.6` | Memory-pressure ratio used to position the engine timeouts. Leave as-is unless tuning |

Disk cache (the `.env.example` lines here are shipped commented out, with
values that match the code defaults):

| Variable | Code default | `.env.example` | Purpose |
|----------|--------------|----------------|---------|
| `DISK_CACHE_DIR` | `./data/vcache` | commented `./data/vcache` | LMDB disk-cache directory. Must sit on a persistent volume in Docker or the cache vanishes on every restart |
| `DISK_CACHE_ENABLED` | `1` | commented `1` | Set `0` to disable the disk tier |
| `DISK_CACHE_MAX_BYTES` | `19327352832` (18 GiB) | commented `19327352832` | Total disk-tier cap. Lower it on a small VPS disk; eviction skips entries younger than the pin window first |
| `DISK_CACHE_PER_VIDEO_BYTES` | `6442450944` (6 GiB) | commented `6442450944` | Per-video disk cap |
| `DISK_CACHE_TTL` | `604800` (7 days after last use) | commented `604800` | Seconds a cache entry lives after last use |
| `DISK_CACHE_NEW_PIN_S` | `86400` (24 h) | commented `86400` | Don't evict a newly added film for this long; the total cap still wins if everything is pinned |

### Tuning: small VPS versus big box

- **~1 GB VPS (the shipped profile):** keep the `.env.example` streaming
  values (`STREAM_RAM_PER_VIDEO_MB=64`, `STREAM_INFLIGHT_MB=48`,
  `STREAM_PREFETCH_AHEAD_MB=80`). The code defaults (`300` / `200` / `192`)
  multiplied by concurrent streams can OOM a 1 GB machine. Also lower
  `DISK_CACHE_MAX_BYTES` to fit your actual disk - the 18 GiB default is a
  cap, not a reservation, but it assumes you have the space.
- **Bigger box (3 GB RAM and up):** you may raise the RAM and in-flight caps
  toward or past the code defaults. Raise helpers first
  (`TELEGRAM_HELPER_BOT_TOKENS`, up to 10), then `STREAM_START_PARALLEL` and
  `TELEGRAM_CLIENT_CONCURRENCY`. Do it one knob at a time and watch the logs
  for `Batch ... timed out` and the `Housekeeping` cache lines - if batches
  start timing out, you went too far or the disk is the bottleneck.
- In both cases: restart after changing values, and remember the RAM tier is
  empty after every restart regardless of these settings. Only the disk tier
  survives, and only if `DISK_CACHE_DIR` is on persistent storage.

## Optional features

### Google Drive

| Variable | Purpose |
|----------|---------|
| `GDRIVE_CLIENT_ID` | Google Drive OAuth client id |
| `GDRIVE_CLIENT_SECRET` | Google Drive OAuth client secret |
| `GDRIVE_REDIRECT_URI` | OAuth callback, shipped shape `http://localhost:7680/api/gdrive/auth/callback` - change the host to your public URL when deployed |

### Subtitles

| Variable | Code default / `.env.example` | Purpose |
|----------|-------------------------------|---------|
| `SUBTITLE_LANGUAGES` | `en` / `en` | Default subtitle language(s), comma-separated IETF tags |
| `SUBTITLE_PROVIDERS` | `podnapisi,tvsubtitles,addic7ed` / same | Keyless subtitle providers. OpenSubtitles.com is added automatically when its API key is set |
| `OPENSUBTITLES_API_KEY` | empty / empty | OpenSubtitles.com key. The key alone enables search plus 5 downloads/day on the free tier |
| `OPENSUBTITLES_USERNAME` | empty / commented | OpenSubtitles account username, optional with the key |
| `OPENSUBTITLES_PASSWORD` | empty / commented | OpenSubtitles account password, optional with the key |

### Movie grabber (search in Telegram groups)

See [grabber.md](grabber.md) for the full setup, including generating the
user-account session strings.

| Variable | Purpose |
|----------|---------|
| `GRAB_GROUP_USERNAMES` | Comma-separated source group usernames (no `@`, no `t.me/` link). The grabber user accounts must already be members of these groups |
| `GRAB_BOT_USERNAMES` | Bots per group, positional - one entry per group, an empty entry means auto-detect the replying bot (for example `bot1,,bot3`) |
| `GRAB_SESSION_STRINGS` | Comma-separated user-account session strings for parallel grabbing, one per number/group recommended. These are full Telegram logins - treat them like passwords |
| `GRAB_KEEP_MESSAGES` | `1` keeps grabber search/bot messages in the group instead of deleting them, avoiding "deleted message" clutter |

### Proxy and misc

| Variable | Purpose |
|----------|---------|
| `MT_PROXY_URL` | Optional MTProto proxy, for example `socks5://user:pass@host:1080`. Empty means a direct connection |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token for tunnel/DNS management |
| `DEBUG_PASSWORD` | Covered under server/auth above; enables `/api/diag/*` diagnostics |

## Related pages

- [installation.md](installation.md) - install steps, storage channel setup, updating, backup
- [troubleshooting.md](troubleshooting.md) - symptom-by-symptom fixes
- [deployment.md](deployment.md) - operations runbook and log greps
