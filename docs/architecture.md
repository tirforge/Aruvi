# Aruvi Architecture -- Simple Explanation

## What is Aruvi?

Aruvi is a **media streaming platform** that stores files in Telegram and streams them to web/TV apps.

**Think of it like:** Netflix, but your "video library" lives in a private Telegram channel instead of S3.

---

## The Big Picture (3 Parts)

```
+--------------+     +--------------+     +--------------------+
|   Your TV    |---->|  Aruvi API   |---->|  Telegram Channel  |
|  / Browser   |<---|  (Port 7680) |<---|  (Your Storage)    |
+--------------+     +--------------+     +--------------------+
                            |
                     +------+------+
                     |  Disk Cache |
                     |  /vcache/   |  <- persists across restarts
                     +-------------+
```

1. **Client** -- Web browser, Android TV app, or mobile web
2. **Aruvi API** -- FastAPI server that handles auth, streaming, search
3. **Telegram Channel** -- Where files actually live (each file = 1 message)
4. **Disk Cache** -- Local SSD cache so we don't re-download from Telegram every time

---

## How a Video Plays

```
User clicks "Play" on movie.mp4
         |
         v
+-------------------------------------+
| 1. API checks: "Do I have this in   |
|    RAM cache?" -> Yes -> Stream fast  |
+-------------------------------------+
         | No
         v
+-------------------------------------+
| 2. Check disk cache (/vcache/)      |
|    -> Yes -> Stream from SSD          |
+-------------------------------------+
         | No
         v
+-------------------------------------+
| 3. Fetch from Telegram (slow)       |
|    -> Save to RAM + Disk             |
|    -> Stream to user                 |
+-------------------------------------+
```

**Key insight:** First play is slow (Telegram download). Second play is instant (local cache).

---

## The 11 Bots (Why So Many?)

Telegram limits how fast one bot can download. Solution: **11 bot accounts** working in parallel.

- **Bot 0 (Main)** -- Handles user commands, uploads, login
- **Bots 1-10 (Helpers)** -- Only download chunks for streaming

They all connect to the same storage channel. Round-robin load balancing.

---

## Two-Tier Cache (The Secret Sauce)

| Layer | Size | Speed | Persists? |
|-------|------|-------|-----------|
| **RAM (Hot)** | 300 MB per video code default (`STREAM_RAM_PER_VIDEO_MB`; 64 MB in shipped `.env.example` for ~1 GB VPS) | ~Memory speed | No Lost on restart |
| **Disk (Cold)** | 18 GB total / 6 GB per video (`DISK_CACHE_*`) | ~SSD speed | Yes 7 days after last use |

**Prefetcher:** While you watch, we silently download the next ~192 MB ahead of you (code default; 80 MB in shipped `.env.example`) -- so seeking is instant.

**Warm-on-add:** the moment a film is uploaded or grabbed, Aruvi pulls a 32 MiB
head window (+ container header and tail index) into the disk tier, then fills
the rest of the film in the background. New content is the most likely thing
to be watched that day, so the first play and early seeks are disk reads. The
same pre-roll runs on hover, on boot, and around the saved position for
"Continue watching" -- all at background priority, aborting as soon as a real
viewer needs the bots.

**Restart memory:** aggregate cache totals (`stats:total`, per-video sizes) are
persisted in the same LMDB transaction as each chunk, so a boot restores the
cache index in O(videos) instead of scanning every chunk.

---

## Request Lifecycle (What Happens on One API Call)

```
GET /api/files/42
     |
     v
main.py (FastAPI app)
     |  CORS -> exception handlers
     v
routers/files.py @router.get("/{file_id}")
     |  Depends(get_current_user)      <- JWT check (24h token)
     |  Depends(get_db)                <- AsyncSession
     v
models.py (SQLAlchemy async)
     |  SELECT * FROM files WHERE id=42 AND user_id=<you>
     v
schemas.py (Pydantic)
     |  FileResponse model validates output
     v
JSON back to client
```

Streaming requests skip JWT entirely -- they use the 30-day download token in the query string (see [auth.md](auth.md)).

---

## Component Inventory

| Module | Role | Key Exports |
|--------|------|-------------|
| `main.py` | App assembly, CORS, startup/shutdown | `app` |
| `config.py` | Pydantic Settings, all env vars | `get_settings()` |
| `database.py` | Async engine + session factory | `get_db`, `engine` |
| `models.py` | 5 SQLAlchemy tables | `User`, `File`, `Folder`, ... |
| `auth.py` | JWT mint/verify, token factories | `create_access_token`, `create_download_token` |
| `streaming.py` | Cache tiers, workers, prefetcher, range logic | `_cache_manager`, `_backpressure` |
| `telegram.py` | 11-bot pool, chunk fetch, message cache | `get_client`, `stream_media` |
| `disk_cache.py` | Disk tier on LMDB (atomic writes, size-capped TTL + LRU) | `put`, `get`, `touch` |
| `patch.py` | Telethon client wrapper + listener registry | `resolve_listener`, `cancel_listener` |
| `bot.py` | Command handlers (/start codes, admin) | router registration |
| `grabber.py` | Movie search across source channels | `search_movie` |
| `subtitles.py` (provider logic) | Multi-provider subtitle search | provider functions |
| `gdrive.py` | Google Drive OAuth + import | auth URL builders |
| `routers/*` | 11 HTTP routers (see [api.md](api.md)) | `router` |

---

## Configuration Reference (defaults from code)

### Streaming & Cache
| Env Var | Default | Meaning |
|---------|---------|---------|
| `CHUNK_SIZE` | 1 MB (fixed) | Telegram fetch granularity |
| `STREAM_RAM_PER_VIDEO_MB` | 300 code default (64 in shipped `.env.example`) | RAM hot-cache cap per video |
| `STREAM_INFLIGHT_MB` | 200 code default (48 in shipped `.env.example`) | Un-backlogged in-flight data per stream |
| `STREAM_MAX_CONCURRENT` | 4 | Worker semaphore per stream |
| `STREAM_PREFETCH_AHEAD_MB` | 192 code default (80 in shipped `.env.example`) | How far ahead to prefetch |
| `STREAM_BATCH_SIZE` | 10 | Chunks per `stream_media` batch |
| `STREAM_START_PARALLEL` | 8 | Bots racing the player's first 8 MiB |
| `STREAM_START_HEDGE` | 2 | Hedge runners for the first chunk only |
| `STREAM_PREROLL_HEAD_BYTES` | 8388608 | Hover/boot pre-roll window (8 MiB) |
| `STREAM_NEW_WARM_HEAD_BYTES` | 33554432 | Head window warmed for a new upload/grab (32 MiB) |
| `STREAM_WARM_PARALLEL` | 4 | Workers used by hover/resume/new-file warm |
| `DISK_CACHE_DIR` | `./data/vcache` | Disk tier location (LMDB) |
| `DISK_CACHE_TTL` | 604800 s | Entry expires 7 days after last activity |
| `DISK_CACHE_MAX_BYTES` | 18 GB | Total disk tier cap |
| `DISK_CACHE_PER_VIDEO_BYTES` | 6 GB | Per-video disk cap |
| `DISK_CACHE_ENABLED` | 1 | Set 0 to disable disk tier |

### Telegram Pool
| Env Var | Default | Meaning |
|---------|---------|---------|
| `TELEGRAM_CLIENT_CONCURRENCY` | 5 | Per-bot download semaphore |
| `TELEGRAM_HELPER_BOT_TOKENS` | -- | Comma-separated; 10 helpers expected |

### Auth
| Env Var | Default | Meaning |
|---------|---------|---------|
| `JWT_SECRET` | required | Signing key (32+ chars) |
| `JWT_EXPIRY_MINUTES` (`jwt_expiry_minutes`) | 1440 (24h) | Access JWT TTL |
| `REFRESH_TOKEN_DURATION` | 4x access TTL (4 days at 24h default) | Refresh TTL (rotates each use) |
| `DOWNLOAD_TOKEN_DURATION` | 30 days | Streaming URL token TTL |

---

## Upload Flow (How Files Get In)

```
User sends file to bot OR grabber imports from source channel
        |
        v
Bot uploads to STORAGE CHANNEL (private, -100...)
        |  message_id returned
        v
INSERT INTO files (channel_message_id, user_id, ...)
        |
        v
File appears in library -- nothing is copied.
Streaming always reads straight from the channel via message_id.
```

**Key insight:** Aruvi never stores video bytes itself. The DB row is just a pointer into the Telegram channel.

---

## Auth in 30 Seconds

| Token | Lifetime | Purpose |
|-------|----------|---------|
| **Access Token (JWT)** | 24h (1440 min) | API calls (`Authorization: Bearer ...`) |
| **Refresh Token** | 4x access TTL (4 days at default; rotates each use) | Get new access tokens (rotates each use!) |
| **Download Token** | 30 days | Streaming URLs (`?token=...` bound to one file) |

**Rotation:** Every refresh = old token dies. Replay attack = impossible.

---

## Key Files (Where to Look)

| Feature | File |
|---------|------|
| Streaming engine | `backend/app/streaming.py` |
| Telegram bots | `backend/app/telegram.py` |
| Disk cache | `backend/app/disk_cache.py` |
| API routes | `backend/app/routers/streaming.py` |
| Auth logic | `backend/app/auth.py` + `routers/auth.py` |
| Movie search | `backend/app/grabber.py` |
| Bot commands | `backend/app/bot.py` |

---

## Design Principles (TL;DR)

1. **Disk is truth** -- RAM caches are disposable
2. **Backpressure everywhere** -- Never unbounded queues
3. **One media session at a time** -- Serializes Telegram auth
4. **Fail fast, retry bounded** -- Timeouts + cooldowns, not infinite retries
5. **Stateless workers** -- Bots share nothing; safe to restart any time