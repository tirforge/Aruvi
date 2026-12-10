# Streaming Engine -- Simple Explanation

## The Problem

Streaming a 2 GB movie from Telegram is slow. We can't make the user wait 30 seconds for the first byte.

## The Solution: Two-Tier Cache

```
+-------------------------------------------------------------+
|                    USER REQUESTS BYTE 0                     |
+-------------------------------------------------------------+
                              |
              +---------------+---------------+
              v                               v
        +-------------+   +-------------------+
        |  RAM Cache  |   |    Disk Cache     |
        |  (Instant)  |   | (18 GB, Fast SSD) |
        +-------------+   +-------------------+
              |                               |
              |  MISS                         |  MISS
              v                               v
       +-------------------------------------+
       |     FETCH FROM TELEGRAM (slow)      |
       |  -> Save to RAM + Disk               |
       |  -> Stream to user                   |
       +-------------------------------------+
```

---

## Three Tiers of Speed

| Tier | When | Speed |
|------|------|-------|
| **RAM Hit** | Rewatching recent video | ~0 ms (memory copy) |
| **Disk Hit** | Watched yesterday / warmed before play | ~5-10 ms (local SSD) |
| **Telegram Fetch** | First time / cold | ~2-15 s (network) |

A warmed 7 MiB window has been measured at **0.2 s / ~111 Mbps** with
`7/7 cached` and zero Telegram RPCs -- that is the disk tier doing the delivery.

---

## Warm Before the First Byte

Cold-start work is moved off the play path wherever possible:

| Trigger | What is warmed | Default |
|---|---|---|
| New upload / grab | 32 MiB head + header + tail, then the whole file in the background | `STREAM_NEW_WARM_HEAD_BYTES=33554432` |
| Hover / focus / touch on a card | First 8 MiB range | `STREAM_PREROLL_HEAD_BYTES=8388608` |
| Boot | Most recent / most recently resumed films | `STREAM_PREROLL_STARTUP_COUNT=3` |
| "Continue watching" click | ~8 MiB window around the saved byte offset + header/tail | `STREAM_RESUME_WARM_CHUNKS=8` |
| Play | 8 bots race the first 8 MiB, 2 hedge runners on chunk 0 | `STREAM_START_PARALLEL=8`, `STREAM_START_HEDGE=2` |

All warm paths:

- skip chunks already on disk,
- use `STREAM_WARM_PARALLEL` workers, each with **its own bot and its own
  `Message`** (Telegram file references are account-bound),
- run at background priority (`STREAM_MEDIA_BG_INFLIGHT`) and abort/pause the
  moment a real playback stream appears.

The whole-file warmer continues after the head is warm, but only while bots are
idle (pauses at 2 concurrent streams or memory pressure, stops after 6 h idle).
Once it finishes, any seek in that film is a disk read.

---

## The Prefetcher (Reads Your Mind)

While you watch byte 0-100 MB, we **quietly download bytes 100-292 MB** in the background (using the code-default 192 MB ahead window; 80 MB in shipped `.env.example`).

- **Ahead:** 192 MB code default (`STREAM_PREFETCH_AHEAD_MB`, ~192 chunks of 1 MB; 80 MB in shipped `.env.example` for ~1 GB VPS)
- **Concurrency:** 1 bot at a time (`STREAM_PREFETCH_CONCURRENCY`)
- **Cap:** 200 MB in-flight code default (`STREAM_INFLIGHT_MB`; 48 MB in shipped `.env.example`)
- **Backs off if:** System memory > 60% (`_memory_pressure()`)

Result: User seeks forward -> **instant** (already in RAM/disk).

---

## Chunk Math (Why 1 MB)

```
CHUNK_SIZE = 1 MB (fixed, matches Telegram's API granularity)

A 2 GB movie = 2048 chunks
RAM tier holds last ~300 chunks   (300 MB code-default window behind playhead; 64 MB in shipped .env.example)
Disk tier holds the whole movie   (18 GB total, 6 GB per-video cap)
Prefetch keeps ~192 chunks ahead of playhead   (code default; 80 MB in shipped .env.example)
In-flight budget: 200 MB code default (48 MB in shipped .env.example) -> at most 200 unbacklogged chunk requests
```

Player requests come in as HTTP Range headers, mapped to chunk indexes:
`chunk_index = range_start // CHUNK_SIZE`

---

## Worker Pool (For Cold Starts)

When neither RAM nor disk has the chunk:

```
1. Acquire _stream_semaphore (STREAM_MAX_CONCURRENT = 4)
2. Launch up to 4 workers (user chunks + prefetch share the pool)
3. Each worker grabs batches of 10 chunks (STREAM_BATCH_SIZE)
4. Fetch via: client.stream_media(message, limit=1, offset=chunk)
5. On success: _resolve_chunk_now() -> acquires backpressure permit
6. On failure: Release permit, retry with fresh message ref
```

**Backpressure:** We only "pay" a permit when a chunk **actually arrives**. Failed fetches don't consume permits.

---

## Anatomy of One Range Request

```
GET /api/stream/42?token=...  Range: bytes=1048576-3145727
  |
  +- 1. Verify download token (sub, fid==42, ver)     [routers/streaming.py]
  +- 2. parse_range_header() -> (start=1MB, end=3MB)   [206 semantics]
  +- 3. Map to chunk indexes 1..3
  +- 4. RAM hit?   -> copy slices, done                [~0 ms]
  +- 5. Disk hit?  -> read files, warm RAM, done       [~5 ms]
  +- 6. Miss?      -> spawn workers -> Telegram fetch
                       -> write disk (atomic tmp+rename)
                       -> warm RAM
                       -> stream bytes as they land
  Response: 206 Partial Content + Content-Range header
```

---

## Message Cache (Don't Ask Telegram Twice)

- Key: `(bot_index, chat_id, message_id)`
- TTL: 15 seconds (`_MSG_REFRESH_MIN_INTERVAL`)
- **Poison tracking:** If a message ref dies (`FILE_REFERENCE`), mark it poisoned -> next force-refresh hits Telegram for real

---

## Circuit Breakers (Don't Make Things Worse)

| Breaker | Trigger | Cooldown |
|---------|---------|----------|
| Per-DC media auth | `ImportBotAuthorization` fails | 30 s |
| Per-client reconnect | `AuthKeyUnregistered` / `AuthBytesInvalid` | 60 s |
| Force-refresh throttle | Too many refetches for same message | 15 s |

---

## Disk Write Pipeline (Never Block the Event Loop)

The disk tier is **LMDB** (memory-mapped C B+tree), not a file-per-chunk
directory. Each chunk is one atomic write transaction:

```
Worker thread (asyncio.to_thread)      Event Loop
     |                                  |
     +-- txn.put(chunk, data) --------->|  (memcpy into the map)
     +-- txn.put(meta, size)  --------->|  (same transaction)
     +-- stats:total += n bytes ------->|  (same transaction)
     +-- vsize:<chat>:<msg> += n ------>|
```

- One transaction per chunk; readers never see a half-written value.
- Aggregate totals are written in that same transaction, so restarts restore
  used bytes and per-video sizes in **O(videos)** instead of scanning every
  chunk (a one-time full scan rebuilds and rewrites them for an old cache).
- The LMDB map grows on demand up to `2 x DISK_CACHE_MAX_BYTES`; the file only
  occupies what is actually written.
- Eviction is LRU by last use + TTL, with a per-video cap (`6 GB`) and a global
  cap (`18 GB`). Deleting chunks updates the persisted totals atomically.

---

## Failure Modes (What Happens When Things Break)

| Scenario | What Happens |
|----------|--------------|
| Chunk missing from disk mid-stream | Fallback: fetch single chunk from Telegram (`_fetch_chunk_now`) |
| Batch times out (30 s) | Cancel batch, worker exits, next worker retries |
| Telegram `FLOOD_WAIT` | Client `sleep_threshold=15` absorbs short waits |
| OOM (container > 90%) | `_memory_pressure()` -> pause prefetch, aggressive LRU evict |