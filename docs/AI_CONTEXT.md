# Aruvi -- AI Agent Context

> Read this first if you are an AI agent working in this repo. It is the
> canonical, factual map. Human docs live in `../README.md` + this `docs/`
> folder; agent runbook details (live deploy, log greps) live in `AGENTS.md`
> (same folder as this file).
> Last verified against `main` @ `5282f74` (2026-12-10).

## What Aruvi is

Telegram-backed, self-hosted media streaming platform. Files live in the
operator's **own private Telegram channel**; Aruvi ships **no content**.
FastAPI streams files (range requests, multi-bot parallel chunk fetch) to
web / Android / Android TV / desktop clients, with a two-tier cache
(RAM hot tier + LMDB disk tier).

Repo: https://github.com/tirforge/Aruvi | Demo: https://movie.aaruvi.space

## Repo map

| Path | What |
|------|------|
| `backend/app/streaming.py` | Streaming core: chunk fetch, hedging, prefetch, warmers, cache tiers |
| `backend/app/telegram.py` | Bot clients pool (1 main + up to 10 helpers), startup warm |
| `backend/app/disk_cache.py` | LMDB disk cache (18 GB / 6 GB per video, 7-day TTL, persisted totals) |
| `backend/app/auth.py`, `backend/app/routers/auth.py` | JWT auth + refresh rotation, login codes/tickets |
| `backend/app/grabber.py`, `backend/app/text_decode.py` | Movie grabber (Telegram group search), mojibake repair |
| `backend/app/bot.py` | Telegram bot commands (upload/share/etc.) |
| `backend/app/routers/` | auth, files, folders, streaming, tv, admin, gdrive, legal, diagnostic, grab, subtitles, setup |
| `backend/run.py` | Entrypoint (port 7680, honours `SERVER_HOST/PORT`, uvloop fallback) |
| `backend/run_nouvloop.py` | **Linux-only** fallback, hardcodes 7680, crashes on Windows (unguarded `libc.so.6`) — never recommend it on Windows |
| `backend/app/static/` | Prebuilt frontend bundle served by FastAPI (rebuild via frontend build) |
| `frontend/` | React SPA (`vite build` → `../backend/app/static`, dev server :3000 → proxy /api → :7680) |
| `android/` | Kotlin + Jetpack Compose; flavors `device(mobile,tv) x edition(demo,selfhost)`, `versionName 4.0.0` |
| `scripts/setup_helper.py` | Standalone Telethon helper (Codespaces-friendly): IDs + session strings |
| `docs/installation.md` | **Human installation/hosting guide (start here for setup questions)** |
| `docs/troubleshooting.md` | Symptom → cause → fix |
| `docs/configuration.md` | Env-var reference (code default vs `.env.example`) |
| `docs/deployment.md` | VPS runbook; `AGENTS.md` = agent cheat sheet + live-deploy rules |

## Source of truth rules (read before editing docs or config)

1. **Config defaults exist twice.** Code defaults live in
   `backend/app/streaming.py` / `config.py` / `disk_cache.py`
   (RAM 300 MB, inflight 200 MB, prefetch 192 MB, batch 10,
   start-parallel 3, hedge 1). `.env.example` ships **live-tuned smaller**
   values for ~1 GB VPSes (RAM 64, inflight 48, prefetch 80,
   start-parallel 8, hedge 2). Never present one set as the other;
   update `docs/configuration.md` + README table when changing either.
2. **Routes:** 12 routers registered in `backend/app/main.py` under `/api`
   (+ `/health`, `/api/status`). FastAPI `/docs` is **disabled**.
   There is no `/diag/active` endpoint. Setup onboarding is gated by
   `SETUP_PASSWORD`. See `docs/api.md`.
3. **Auth:** 24h access JWT (1440 min); refresh rotates every use, server
   stores SHA-256 hash only; web login = single-use ticket + 8-char codes
   claimed in Telegram; download tokens bind to `file_id`; share hash is a
   bearer secret (unshare = `public_hash=NULL`, old link dead instantly).
4. **Port:** 7680 everywhere (`Dockerfile`, `docker-compose.yml`, `run.py`,
   `.env.example`). 24696 is only the manual no-`.env` fallback in
   `config.py` — not a product port.

## Streaming invariants -- do not break

- Telegram file references are **account-bound**: each pool worker must
  fetch its **own** `Message`; reusing one bot's message on another bot
  fails with `FILE_REFERENCE_INVALID`.
- Background warm (hover/resume/new-file) must **abort when a real stream
  is live** — playback always outranks speculative caching.
- Backpressure permits are acquired **only on successful chunk delivery**.
- Hedge the first chunk sparingly (`should_hedge` gates on pool EWMA/RTT);
  duplicate fetches are pure Telegram rate-limit waste.
- Disk cache is **derived data** (rebuilds from Telegram). Session files,
  `.env`, and the DB are **never** deletable/regenerable. Never delete
  LMDB files while the server runs.
- `STREAM_*` tuning is read at process start — changes need a restart.

## Security invariants

- Never commit/print: `.env`, `*.session`, `data/`, session strings,
  Telegram tokens, signing keystores, `JWT_SECRET`. Session strings are
  full Telegram logins.
- Public demo images must not contain piracy-channel branding/posters --
  `docs/demo-shots/watch-*.png` posters are intentionally pixelated.
- Report vulns privately via GitHub Security Advisories (`SECURITY.md`).
- Behind a tunnel set `SERVER_HOST=127.0.0.1` so origin :7680 is not
  directly reachable.

## Verify before pushing (from AGENTS.md)

```bash
# Backend (Python 3.11+)
cd backend && python -m compileall -q app && python -m pytest tests -q
# Frontend
cd frontend && npx tsc --noEmit && npx eslint . --max-warnings 0 && npm run build
# Android (JDK 17 + SDK)
cd android && ./gradlew :app:assembleMobileDebug :app:assembleTvDebug
```

Docs-only changes: check relative links resolve, headings/anchors,
no mojibake sequences, no stale literals (`15-min JWT`,
`/diag/active`, real VPS IPs/channel IDs, `300 MB` without the
`.env.example` caveat).

## Deploy warning (live VPS, from AGENTS.md)

- **Never combine kill + start in one command** — `setsid` holds the
  shell pipe. Kill, copy, start are separate steps; verify with
  `Application startup complete` in the log (+15s).
- Live paths/logs in `AGENTS.md` (`/home/container/...`, `grabber.log`)
  describe the Linux container host, **not** local Windows
  (`C:\Users\Thirupathi\Aruvi`). `origin` is a clean HTTPS URL (no PAT).

## Symptom -> start here

| Symptom | First file to check |
|---------|---------------------|
| 401 on refresh | `auth.py` rotation rules above; `docs/auth.md` |
| Slow/black first play, HEAD 405 | proxy HEAD passthrough; `docs/streaming.md`, troubleshooting |
| Endless `upload.GetFile` / `Batch timed out` | stuck media session / memory pressure → restart; `streaming.py` |
| Bots won't connect | `.env` tokens; `telegram.py` warm log |
| Uploads not appearing | bot not channel admin / wrong `-100` ID; installation section 6 |
| Cast no playback | server URL must be publicly routable; installation section 8 |
| `sqlite3 locked` | two processes on same `data/` — kill the duplicate |
| Grabber finds nothing | user account must join groups; `grabber.md` |

## Docs index

All guides live in this `docs/` folder, except the repo-root `../README.md`
(overview) | `installation.md` (host it) |
`configuration.md` (tune it) | `troubleshooting.md` (fix it) |
`architecture.md` | `api.md` | `streaming.md` |
`auth.md` | `data-model.md` | `grabber.md` |
`deployment.md` (runbook) | `testing.md` |
`ui-design.md` | `CONTRIBUTING.md` | `CHANGELOG.md` |
`SECURITY.md` | `AGENTS.md` (agent runbook)
