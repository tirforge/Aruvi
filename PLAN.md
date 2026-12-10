# Aruvi -- Cold-Start, Throughput & Cleanup Plan

Status: in progress
Date: 2026-12-06
Target: `https://movie.aaruvi.space` -- VPS `ubuntu@<your-vps-host>` (`/home/ubuntu/Aruvi`)
Goal: fastest possible first frame and "Continue watching" for ~2 concurrent viewers, with a clean, low-junk host.

---

## 0. Context / constraints

- 2 concurrent viewers; ~10 Telegram bot accounts (1 main + 9 helpers); Oracle Mumbai, 2 vCPU, ~951 MiB RAM, 8 GiB swap, 45 GB disk.
- Telegram rate limits are **per account**, not per IP. There is no proxy/CF-Worker trick; the levers are more bots, fewer duplicate RPCs, and more cache hits. Logs show zero `FLOOD_WAIT`.
- `STREAM_*` tuning is read at process start; changes need a `systemctl restart aruvi`.
- Disk cache is **derived data** (rebuilds from Telegram). Session files, `.env`, and the Postgres DB are **never** deleted.

---

## 1. Environment tuning (`.env`, one restart, fully reversible)

File: `/home/ubuntu/Aruvi/backend/.env`

| Variable | Old | New | Why |
|---|---|---|---|
| `STREAM_START_PARALLEL` | 3 | **8** | The player's first range (~8 MiB) is split across 8 bots instead of 3 -> ~2-3x faster first buffer. Capped at 8 in code. |
| `STREAM_START_HEDGE` | 1 | **2** | Race the very first chunk on 2 bots; only at stream start, ~1 extra RPC per play. |
| `STREAM_PREROLL_HEAD_BYTES` | 3 MiB | **8388608** (8 MiB) | Hover/boot warm covers the whole first range -> press-play is a disk read. |
| `STREAM_BATCH_SIZE` | 4 | **6** | More chunks in flight while bots are idle. Revert to 4 if "Slow batch" warnings climb. |
| `STREAM_MEDIA_BG_INFLIGHT` | 2 | **4** | Lets the parallel pre-roll actually use 4 bots at once (background only; playback has its own budget). |
| `TELEGRAM_WARM_PRIMARY_BOTS` | 4 | **8** | Cold bots are score-penalised, so `STREAM_START_PARALLEL=8` can only fan out across warm bots. Warming up to 8 at boot (background, 60 s deadline) makes the start parallelism real. |
| `DISK_CACHE_MAX_BYTES` | 12884901888 (12 GiB) | **19327352832** (18 GiB) | Bigger disk tier so today's films stay resident and are served from disk across restarts. |
| `DISK_CACHE_PER_VIDEO_BYTES` | 3221225472 (3 GiB) | **6442450944** (6 GiB) | A full 3-5 GiB film now fits, so every seek in it can be a disk read. |
| `STREAM_NEW_WARM_HEAD_BYTES` | 8 MiB (default) | **33554432** (32 MiB) | New uploads/grabs are warmed immediately over a much larger opening window. |

Unchanged on purpose: `STREAM_MEDIA_INFLIGHT=16` (8 start chunks + prefetch already use it).
Rollback: restore the values, `sudo systemctl restart aruvi`.

### New: warm when a film is added

Both write paths -- Telegram `/upload` (`bot.py`) and the grabber (`grabber.py`) -- call
`warm_new_file_background()` as soon as the `File` row is committed:

1. Fetch a 32 MiB head window + header + tail index into the disk tier immediately
   (parallel, `STREAM_WARM_PARALLEL` bots, each fetching its own `Message`).
2. Then start `start_whole_file_warm()`, which fills the rest of the film only while
   the bots are idle (pauses at 2 live streams / memory pressure, 6 h idle stop).

So the film people are most likely to open that day is already in the disk cache
before the first play, and later seeks are disk reads too. Both steps are background
priority and abort on real playback.

---

## 2. Code changes

### A. Parallel hover/boot warm -- `streaming.py::warm_file_cache`
- Today: one client, chunks fetched serially (`for idx_chunk in wanted`), 3-6 s.
- New: fetch the message once, then `STREAM_WARM_PARALLEL` (default 4) workers each acquire their **own** pool client and pull from an `asyncio.Queue`; skip chunks already on disk; **abort immediately when `_forward_streams` is non-empty** (playback always outranks speculative warm).
- Important: each worker fetches its **own** `Message`. Telegram file references are account-bound, so reusing one bot's message on another bot fails with `FILE_REFERENCE_INVALID` (this was caught in testing: initially only 1 chunk warmed).
- Safe because warm only runs with zero live streams.
- Verify: `POST /api/stream/{id}/warm` -> `Pre-roll warmed N chunk(s)` appears faster.

### B. Warm around the resume position -- biggest felt win
- `warm_file_cache(..., resume_start: int | None = None)`: when set, warm an ~8 MiB window starting at the aligned resume byte, plus the header chunk and tail chunk when budget allows (cap `STREAM_RESUME_WARM_MAX_CHUNKS`, default 12).
- `routers/streaming.py::warm_file`: join `WatchProgress` for this user+file, compute
  `resume = file_size * position / duration` when `duration > 0`, `position > 5 s`, `position < duration - 30 s`.
- `telegram.py` startup pre-roll: order by `COALESCE(MAX(watch_progress.updated_at), files.created_at) DESC`, pass each film's resume offset, so the film you're actually resuming is warmed on boot.
- Why: hover warms byte 0; you resume at 32:00, which is 100% cold today.
- Risk: a few extra speculative chunks; hard cap prevents blowup.

### C. Stop wasting hedges -- ~40 % fewer duplicate RPCs
- Measured 44 hedge attempts / 26 wins -> 18 duplicate chunk fetches.
- `ClientPool.should_hedge(idx)`: only hedge when the primary bot's EWMA `mbps` is below the pool **median** or its `rtt` is above the pool **p75**; unknown/cold bots keep hedging.
- `_get_chunk_hedged` skips the hedge path when `should_hedge` is false and just awaits the primary.
- Effect: request pressure down, tail latency unchanged (slow bots still hedge). Verify via hedge counters.

### D. Persist disk-cache totals -- O(1) boot instead of full LMDB scan
- `disk_cache.py`: store `stats:total` and per-video/activity counters in the **same LMDB transaction** as chunk writes/deletes.
- On open, read the persisted totals; only fall back to a full `_rebuild_index` scan if the keys are missing/invalid (first boot after upgrade), then write them back.
- Boot time stops scaling with cache size (matters at 7-12 GB).
- Risk: drift could mis-enforce caps; missing/invalid stats trigger a one-time reconcile scan.

### E. Cache the file row per range request
- `routers/streaming.py::stream_file` currently does a JWT decode + remote Postgres `SELECT` on every 8 MiB range.
- Add a small TTL LRU (`(user_id, file_id)` -> `File` snapshot, ~256 entries / 60 s). Removes a network round-trip from every seek.
- Must invalidate/honor deletion; cache only immutable-ish fields (`channel_message_id`, `file_size`, `file_type`, `file_name`, `mime_type`).

### F. Mobile warm
- `FileCard.tsx` / `HomeView.tsx`: `warmFile` is only on `onMouseEnter`; phones never hover.
- Add `onTouchStart` + `onFocus` so mobile warm starts on first touch, not on play.
- Needs `tsc --noEmit` + `vite build`; deploy built assets.

---

## 3. Host cleanup ("clear all data")

Safe to delete (derived / transient):
- `/home/ubuntu/Aruvi/data/vcache/` -- media chunk cache (rebuilds)
- `/home/ubuntu/Aruvi/backend/data/vcache/` -- orphan duplicate cache
- `~/.cache/pip`, `~/.cache/opencode`
- `/home/ubuntu/tmp/*` (scratch)
- `/home/ubuntu/Aruvi/data/teleplay.db*` -- stale SQLite leftover (live DB is Postgres)
- Old logs (`aruvi.log` truncated, `cf.log`, `oc.log`, `paseo-*.log`)
- Stale `backend/app/static/assets/index-*.js` not referenced by the current `index.html`
- `**/__pycache__` under `backend/`

**Never delete:** `*.session` / `*.session-journal` (Telegram auth), `backend/.env`, Postgres DB.
Not touched: `~/.hermes` (3.5 G, separate agent tooling), `opencode-proxy`.

---

## 4. Deploy

1. Local: `python -m compileall -q app`, pyflakes, frontend `tsc --noEmit` + `vite build`.
2. `git add` -> `commit` -> `push origin main`.
3. VPS: `git fetch -q origin && git reset --hard origin/main`.
4. Apply `.env` tuning (untracked, survives reset).
5. `sudo systemctl restart aruvi`.
6. Verify: `/health` 200, `/tmp/health.sh` (0 tracebacks/errors/timeouts/watchdog), `/tmp/boot_profile.sh` (time-to-health), `/tmp/time3.sh` (2x25 MB ranges ~20 Mbps), hedge counters, warm timing, disk cache refilling.

---

## 5. Verification matrix

| Check | Pass criteria |
|---|---|
| Boot | `/health` 200, 10/10 bots, no tracebacks |
| Health window | 0 `is_started`, 0 request/batch timeouts, 0 watchdog trips |
| Cold first range | >= ~20 Mbps per 25 MB range |
| 2 concurrent | both complete, no cross-stall |
| Resume warm | `/warm` warms around saved position, not byte 0 |
| Hedge | attempts v, wins/attempts ratio ^ |
| Disk totals | restart shows recovered bytes without a full scan |
| Frontend | `tsc` clean, `vite build` clean, deployed bundle loads |

---

## 6. Rollback

- **Tuning**: restore the four `.env` values, restart.
- **Code**: `git revert <sha>` (or `git reset --hard <previous>` on the VPS), restart.
- **Cache**: deleting `vcache` is only a temporary cold-start cost; it rebuilds automatically.

---

## 7. Execution order

`PLAN.md` -> VPS cleanup -> `.env` tuning -> B (resume) -> A (parallel warm) -> C (hedge) -> F (mobile) -> D (LMDB totals) -> E (file-row cache) -> compile/tests -> deploy -> verify.

---

## 8. Measured results (2026-12-06, live `movie.aaruvi.space`)

| Check | Result |
|---|---|
| Boot to `/health` 200 | ~21 s (imports dominate; disk-cache restore logged at ~5 s, `init_db` fast path) |
| Disk-cache restore | `restored 5 video(s), 214 MB from persisted totals` -- no full LMDB scan |
| Warm resume window (msg 489, resume 408 MB) | 9 chunks fetched in parallel; indices `[0, 407, 409-414, 1505]` |
| Hedge after trim | `attempts=0` during normal playback (was 44 attempts / 26 wins) |
| 2 concurrent 25 MB ranges | ~21-33 Mbps each |
| Sequential cold-ish 25 MB | ~19-26 Mbps |
| Health window | 0 tracebacks, 0 errors, 0 warnings, 0 request/batch timeouts, 0 watchdog trips |
| Bots warm at boot | 6 (up from 4; 8 jobs start, 60 s background deadline) |
| Host cleanup | ~2 GB vcache + orphan cache, pip cache, tmp, stale SQLite/logs/pycache removed |
| Disk tier after increase | `max_mb=18432` (18 GiB), used ~6.6 GiB; persisted totals restored 11 videos |
| Warm-on-add | `warm_new_file_background()` wired into `bot.py` upload and `grabber.py`; 32 MiB head + tail, then whole-file warm |
| Disk-served range (warmed window) | 7 MiB in 0.2 s, `7/7 cached`, **111 Mbps** (no Telegram RPC) |
