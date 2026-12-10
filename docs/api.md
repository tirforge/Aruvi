# API Reference

All routes live under `/api` except `/privacy`, `/terms`, and `/health`. Auth-protected routes expect `Authorization: Bearer <access_token>` (24h / 1440-min JWT; refresh rotates).

**Base URL:** `http://localhost:7680/api` (or your own deployment URL)

---

## Route Map

| Router | Prefix | Auth | Purpose |
|--------|--------|------|---------|
| auth | `/api/auth` | Mixed | Login, tokens, sessions |
| files | `/api/files` | JWT | File CRUD, progress, sharing |
| folders | `/api/folders` | JWT | Folder tree CRUD |
| streaming | `/api/stream` | Download token / public | Video streaming |
| tv | `/api/tv` | JWT | TV-optimized browsing |
| grab | `/api/grab` | JWT | Movie search & import |
| gdrive | `/api/gdrive` | JWT | Google Drive import |
| subtitles | `/api/subtitles` | JWT | Subtitle search & fetch |
| admin | `/api/admin` | Admin | User management, stats |
| diag | `/api/diag` | DEBUG_PASSWORD | Health & diagnostics |
| setup | `/api/setup` | `SETUP_PASSWORD` (503 when unset) | One-shot Telegram login helper |
| legal | `/privacy`, `/terms` | None | Static HTML pages |

---

## Authentication (`/auth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/auth/bot/info` | None | Bot username for login deep-links |
| POST | `/auth/generate-code` | None | Create TV pairing code (10 min TTL) |
| POST | `/auth/verify-code` | None | Poll: code claimed? -> returns token pair |
| POST | `/auth/code` | None | Legacy alias for verify-code |
| POST | `/auth/refresh` | Refresh token | **Rotates** refresh token; replay = 401 |
| POST | `/auth/exchange-ticket` | Single-use ticket | Exchange a single-use bot web-login ticket for the access/refresh token pair |
| GET | `/auth/me` | JWT | Current user profile |
| POST | `/auth/logout-all` | JWT | Bump `auth_version`, kill all sessions |

### Login flow (TV)
```
1. POST /auth/generate-code        -> {code, bot_username, expires_in}
2. User sends /start <CODE> to bot in Telegram
3. TV polls POST /auth/verify-code -> {access_token, refresh_token}
4. On 401 later: POST /auth/refresh with refresh_token
```

---

## Files (`/files`)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/files` | List files (paginated, filter by folder) |
| GET | `/files/recent` | Recently added |
| GET | `/files/continue-watching` | In-progress items |
| GET | `/files/storage` | Quota usage summary |
| GET | `/files/{file_id}` | File metadata |
| PATCH | `/files/{file_id}` | Rename / move file |
| DELETE | `/files/{file_id}` | Delete file (+ Telegram message) |
| POST | `/files/batch-delete` | Delete many at once |
| POST | `/files/batch-move` | Move many to folder |
| PUT/POST | `/files/{file_id}/progress` | Save watch position |
| GET | `/files/{file_id}/progress` | Get watch position |
| POST | `/files/{file_id}/share` | Enable public share (returns hash) |
| DELETE | `/files/{file_id}/share` | Disable public share |
| POST | `/files/{file_id}/download-token` | Mint 30-day streaming token |

---

## Folders (`/folders`)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/folders` | List root-level folders |
| GET | `/folders/tree` | Full nested tree |
| GET | `/folders/{folder_id}` | One folder |
| POST | `/folders` | Create folder |
| PATCH | `/folders/{folder_id}` | Rename / move |
| DELETE | `/folders/{folder_id}` | Delete subtree |
| POST | `/folders/batch-delete` | Delete many |
| POST | `/folders/batch-move` | Move many |

---

## Streaming (`/stream`) -- no JWT, uses download tokens

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/stream/{file_id}?token=...` | Download token | Video stream w/ Range support (206) |
| GET | `/stream/dl?...` | Download token | Direct download (Content-Disposition) |
| GET | `/stream/{file_id}/thumbnail?token=...` | Download token | JPEG thumbnail |
| GET | `/stream/s/{public_hash}` | None | Public shared stream (VLC/direct) |
| GET | `/stream/s/{public_hash}/info` | None | Public metadata for the `/w/<hash>` page |
| GET | `/stream/s/{public_hash}/poster` | None | Public still/poster for the page |
| POST | `/stream/{file_id}/warm` | JWT or download token | Best-effort pre-roll warm (background, returns immediately; deduped) |
| GET | `/stream/{file_id}/cast` | JWT or download token | Chromecast stream; remuxes MKV to fragmented MP4 (optional `?audio=` / `?audio_lang=` query) |
| GET | `/stream/debug` | DEBUG_PASSWORD | Cache/session internals |

**Public share page:** `GET /w/{public_hash}` is an SPA route (no auth). It reads
`.../info`, offers *Watch in browser* (full player), *Open in Aruvi app*
(`aruvi://watch/<hash>?server=<origin>`), and *Open in VLC* (direct stream),
plus copy-invite / copy-direct actions. The raw `.../s/{hash}` URL remains the
VLC/download endpoint; revoking the share (`DELETE /files/{id}/share`) kills
all three.

**Range behavior:** single range -> `206 Partial Content`; multi-range -> coalesced into one; open-ended (`bytes=100-`) and suffix (`bytes=-500`) supported; zero-byte files -> plain `200`. Both the authenticated and public stream routes answer `HEAD` with `Content-Length` and `Accept-Ranges: bytes`, which the web player probes before ranged playback.

---

## TV (`/tv`) -- big-screen UI helpers

| Method | Path | Description |
|--------|------|-------------|
| GET | `/tv/browse` | Grid data for browse screen |
| GET | `/tv/revision` | Cheap change-detection counter |
| GET | `/tv/continue` | Continue-watching row |
| GET | `/tv/recent` | Recently added row |
| GET | `/tv/search?q=` | Search |
| GET | `/tv/folder/{folder_id}` | Folder contents |

---

## Grab (`/grab`) -- movie search & import

| Method | Path | Description |
|--------|------|-------------|
| POST | `/grab/search` | Search source channels for a title |
| POST | `/grab/select` | Import selected result into your library |

---

## GDrive (`/gdrive`)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/gdrive/auth` | Start OAuth flow |
| GET | `/gdrive/auth/callback` | OAuth redirect target |

---

## Subtitles (`/subtitles`)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/subtitles/search?file_id=` | Find subtitles for a file |
| GET | `/subtitles/content?id=` | Fetch VTT/SRT content |

---

## Admin (`/admin`) -- requires `is_admin`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/admin/stats` | Platform-wide stats |
| GET | `/admin/users` | All users |
| POST | `/admin/users/{id}/toggle-admin` | Grant/revoke admin |
| DELETE | `/admin/users/{id}` | Delete user + their data |

---

## System stats (`/stats`) -- requires admin JWT **and** `$DEBUG_PASSWORD`

The Stats room in the web app reads this. Two locks, deliberately separate:

1. a valid **admin** JWT in `Authorization: Bearer <token>` (the normal login token);
2. the `DEBUG_PASSWORD` from `.env`, sent in `X-Stats-Password`.

`Authorization` already carries the JWT, so the password uses its own header.
Both are required: the JWT proves *who* you are, the env password proves the
operator opened the booth.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/stats` | Full snapshot (same body as `/api/stats`) |
| GET | `/api/stats` | CPU, RAM, network, chunk cache, disk, uptime, 60-sample history, logs, per-video cache |

The payload includes the streamer log ring and per-video chat/message IDs, so
it is never served to ordinary users. `/api/status` remains the public-safe
dashboard endpoint.

```bash
curl -H "Authorization: Bearer $TOKEN" \
     -H "X-Stats-Password: $DEBUG_PASSWORD" \
     http://localhost:7680/api/stats
```

Payload highlights (Linux):

| Field | Meaning |
|-------|---------|
| `cpu` | Percent of all cores, from cgroup `cpu.stat` usage over a monotonic interval |
| `ram` | `total_gb` / `used_gb` / `percent` from cgroup accounting, falling back to `/proc/meminfo` (`MemTotal` - `MemAvailable`) |
| `net` | `rx_mbps` / `tx_mbps`, summed over real interfaces from `/proc/net/dev` |
| `cache` | RAM chunk cache: `chunks`, `size_mb`, `max_mb` (sum of per-video caps), `hits`, `misses`, `evictions`, `caches`, `per_video_max_mb`, `per_video[]`, `forward` |
| `disk` | `used_mb` (cold tier), `max_mb` (`DISK_CACHE_MAX_BYTES`), `free_gb` / `total_gb` for the cache filesystem, `available_gb` (legacy alias of `free_gb`) |
| `uptime_seconds` | Time since the Aruvi process started |
| `system_uptime_seconds` | Machine uptime from `/proc/uptime`; `null` off Linux |
| `history` | Last 60 `{cpu, ram, rx, tx}` samples for the sparklines |
| `logs` | Streamer log ring (500 lines) |
| `privileged` | Always `true` on this endpoint |

---

## Setup (`/setup`) -- gated by `SETUP_PASSWORD` env (503 when unset)

One-shot Telegram login helper for self-hosters. Request fields verified in `routers/setup.py`:

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/setup/send-code` | `setup_key` in body | Body `{setup_key, api_id, api_hash, phone}` -> `{token}` |
| POST | `/setup/sign-in` | `setup_key` in body | Body `{setup_key, token, code, password?}` -> `{session_string}` (401 `need_password` when 2FA is on) |

## Health & status

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/health` | None | Liveness; returns `status` and Telegram `client_connected` (HEAD also supported) |
| GET | `/api/status` | None (public-safe) | Dashboard status; logs/bots/per-video detail stripped without DEBUG auth |

## Diagnostics (`/diag`) -- requires `Authorization: Bearer $DEBUG_PASSWORD`

| Method | Path | Description |
|--------|------|-------------|
| GET | `/diag/ping` | Liveness |
| GET | `/diag/bandwidth` | Throughput measurements |
| GET | `/diag/stream?msg=&chat=` | Raw Telegram range test (206 expected) |
| GET | `/diag/clear-cache` | Drop RAM cache |

```bash
curl -H "Authorization: Bearer $DEBUG_PASSWORD" http://localhost:7680/api/diag/ping
```

---

## Error Shapes

All errors return FastAPI defaults:

```json
{"detail": "human-readable message"}
```

| Status | Meaning |
|--------|---------|
| 401 | Missing/expired access token, or replayed refresh token |
| 403 | Download token bound to different file, or stale `ver` claim |
| 404 | Resource not found (or not yours) |
| 429 | Upstream Telegram flood (rare -- absorbed by sleep_threshold) |

Interactive docs are disabled in production (`docs_url=None` in `main.py`); there is no Swagger UI at `/docs`.
