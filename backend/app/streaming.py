"""
Custom streaming utilities for Telegram media files.
Multi-client parallel streaming for maximum download speed.
"""

import asyncio
import ctypes
import gc
import os
import sys
import time
import logging
from collections import deque

from .telegram_errors import flood_wait_seconds, is_auth_bytes_invalid, is_stale_session
from .admission import AdmissionFull, AdmissionTimeout, AdmissionToken, admission_client
from concurrent.futures import ThreadPoolExecutor
from typing import AsyncGenerator
from contextlib import aclosing, asynccontextmanager

from cachebox import TTLCache

try:
    from cachebox import LRUCache
except ImportError:  # pragma: no cover - dependency is in requirements.txt
    LRUCache = None

try:
    _libc = ctypes.CDLL("libc.so.6")
except OSError:
    _libc = None


class CappedSemaphore(asyncio.Semaphore):
    """asyncio.Semaphore whose value never exceeds its initial cap.

    The in-flight backpressure semaphore guards "resolved-but-unyielded" chunk
    data. Chunks served purely from RAM/disk never acquire a permit, but the
    yield loop releases one token per yielded chunk. A plain Semaphore would
    therefore inflate past STREAM_INFLIGHT_MB on cache-heavy streams, weakening
    the OOM bound forever (release() can grow the value arbitrarily). This
    subclass no-ops a release once the value is back at the cap, preserving the
    cold-stream pipeline exactly while bounding cache-served streams too.
    """

    def release(self):
        if self._value < self._initial_cap:
            super().release()

    def __init__(self, value: int = 1):
        self._initial_cap = value
        super().__init__(value)


BATCH_SIZE = int(
    os.environ.get("STREAM_BATCH_SIZE", "10")
)  # chunks per stream_media call
CHUNK_SIZE = 1024 * 1024  # 1 MB per chunk

# Cache profile: RAM is a SMALL hot layer, the disk tier (disk_cache.py) is the
# authoritative big cache. These env knobs retune the RAM/disk balance without
# code edits — defaults are tuned for a ~3 GB / 2-core box where the old 350 MB
# per-video RAM cache + 300 MB prefetch could OOM with 5 concurrent streams.
STREAM_RAM_PER_VIDEO_MB = int(os.environ.get("STREAM_RAM_PER_VIDEO_MB", "300"))
STREAM_INFLIGHT_MB = int(os.environ.get("STREAM_INFLIGHT_MB", "200"))
STREAM_MAX_CONCURRENT = int(os.environ.get("STREAM_MAX_CONCURRENT", "4"))
STREAM_PREFETCH_AHEAD_MB = int(os.environ.get("STREAM_PREFETCH_AHEAD_MB", "192"))
STREAM_PREFETCH_CONCURRENCY = int(os.environ.get("STREAM_PREFETCH_CONCURRENCY", "3"))
# Prefetch load gate: above this many concurrent live streams the ahead-prefetcher
# stops pre-filling entirely. Below it (but >= 2) it paces gentler instead of
# stopping, so the 2nd+ concurrent stream still gets some buffer headroom.
STREAM_PREFETCH_MAX_STREAMS = int(os.environ.get("STREAM_PREFETCH_MAX_STREAMS", "6"))
# Batch fetch budget (s): wall-clock cap for a batch's stream_media, and the
# no-progress stall threshold inside a batch. A slow-but-steady batch is now
# given STREAM_BATCH_TIMEOUT_S total instead of being killed mid-progress.
STREAM_BATCH_TIMEOUT_S = int(os.environ.get("STREAM_BATCH_TIMEOUT_S", "30"))
STREAM_BATCH_STALL_S = int(os.environ.get("STREAM_BATCH_STALL_S", "15"))
# With a first-chunk watchdog, a batch is reassigned if its worker has not
# produced even one chunk in this many seconds (wedged bot / stuck session).
STREAM_BATCH_FIRST_CHUNK_S = max(
    3, int(os.environ.get("STREAM_BATCH_FIRST_CHUNK_S", "8"))
)
# Separate short cap for waiting on a busy bot's transmission slot, so queueing
# behind a slow fetch never eats into the actual fetch budget.
STREAM_SEM_WAIT_TIMEOUT_S = int(os.environ.get("STREAM_SEM_WAIT_TIMEOUT_S", "10"))
# Single-chunk emergency fetch budget (s).
STREAM_CHUNK_TIMEOUT_S = int(os.environ.get("STREAM_CHUNK_TIMEOUT_S", "15"))

# Process-wide budget for in-flight Telegram `upload.GetFile` calls.
#
# Kurigram's Client.stream_media() opens up to EIGHT GetFile requests per call.
# Aruvi runs one worker per connected bot (14 on the live box), so a single
# 8-chunk batch per worker turned into 14 x 8 = 112 concurrent GetFile calls.
# Telegram's own guidance is a small pool of parallel connections per DC; past
# that the DC simply stops answering and every batch dies with "Request timed
# out" (exactly what the live log showed). Every media fetch now goes through
# this semaphore, one GetFile per chunk, so total concurrency stays bounded no
# matter how many bots/workers/streams are active.
STREAM_MEDIA_INFLIGHT = max(1, int(os.environ.get("STREAM_MEDIA_INFLIGHT", "8")))
# Wall-clock cap for ONE GetFile call. A single 1 MiB chunk should return in
# well under a second; 8 s is already generous. When it expires the caller
# rotates to another bot instead of waiting out the 15-30 s batch timeout.
STREAM_MEDIA_REQUEST_TIMEOUT_S = max(
    2, int(os.environ.get("STREAM_MEDIA_REQUEST_TIMEOUT_S", "8"))
)
# Cross-DC media-session creation is a one-off per (bot, DC) and includes
# ExportAuthorization/ImportAuthorization, which Telegram rate-limits and can
# legitimately take tens of seconds. It must NOT be cancelled by the short
# per-chunk timeout: Kurigram registers the session in client.media_sessions
# BEFORE start() completes, so cancelling it leaves a dead entry that every
# later request waits on forever.
STREAM_SESSION_START_TIMEOUT_S = max(
    10, int(os.environ.get("STREAM_SESSION_START_TIMEOUT_S", "25"))
)
# Priority split for the in-flight budget. Live playback/seek traffic acquires
# ``_media_inflight``; every background warmer (whole-file, tail index) draws
# from this separate, small pool so it can NEVER take the last slot from a
# viewer. This is the "priority class" half of the NoBuf design: background work
# is best-effort, live work is protected.
STREAM_MEDIA_BG_INFLIGHT = max(
    1, min(8, int(os.environ.get("STREAM_MEDIA_BG_INFLIGHT", "2")))
)
# Whole-file warmer (NoBuf-style): after playback starts, keep pulling the rest
# of the film into the disk tier in order so seeks and the next open are disk
# reads, not Telegram fetches. Background-only and pausable.
STREAM_WHOLE_WARM = os.environ.get("STREAM_WHOLE_WARM", "1").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)
STREAM_WHOLE_WARM_DELAY_S = float(
    os.environ.get("STREAM_WHOLE_WARM_DELAY_S", "0.3")
)
# Pause warming while this many live streams are active (2 viewers is the box's
# design point, so the warmer yields as soon as a second viewer arrives).
STREAM_WHOLE_WARM_MAX_STREAMS = max(
    1, int(os.environ.get("STREAM_WHOLE_WARM_MAX_STREAMS", "1"))
)
# Stop warming a film once nobody has reported a playhead for this long. Long
# by default: once a viewer starts a film, the warmer finishes the disk copy
# even after they stop watching (it still yields to any other viewer).
STREAM_WHOLE_WARM_IDLE_S = int(os.environ.get("STREAM_WHOLE_WARM_IDLE_S", "21600"))
# Tail index window: MKV cue tables and MP4 ``moov`` boxes live at the end of the
# file. Warming a few MB of tail makes the player's initial seek metadata read a
# disk hit instead of a cold Telegram round-trip.
STREAM_TAIL_INDEX_BYTES = int(
    os.environ.get("STREAM_TAIL_INDEX_BYTES", str(4 * 1024 * 1024))
)
# Downloads arrive as several parallel 8 MiB HTTP ranges. With the playback
# BATCH_SIZE an 8 MiB range is a single batch handled by ONE bot, so every
# range was capped at a single connection's ~1 MB/s and one stalled bot froze
# its whole range. Splitting a download range into smaller batches spreads it
# over several bots, so a single slow connection only delays one 4 MiB piece.
STREAM_DOWNLOAD_BATCH_SIZE = max(
    1, min(16, int(os.environ.get("STREAM_DOWNLOAD_BATCH_SIZE", "4")))
)
# Pre-roll: how much of each film to keep warm (head + tail) on startup and on
# hover. MKV/MP4 players read the header at byte 0 and often the cue/moov index
# at the end, so warming both removes the two hidden cold fetches on open.
_PREROLL_HEAD_BYTES = int(
    os.environ.get("STREAM_PREROLL_HEAD_BYTES", str(3 * 1024 * 1024))
)
_PREROLL_TAIL_BYTES = int(
    os.environ.get("STREAM_PREROLL_TAIL_BYTES", str(1024 * 1024))
)
# "Continue watching" starts mid-file, so warming byte 0 does nothing for it.
# Warm this many chunks (MiB) from the saved position instead.
STREAM_RESUME_WARM_CHUNKS = max(
    1, min(64, int(os.environ.get("STREAM_RESUME_WARM_CHUNKS", "8")))
)
STREAM_RESUME_WARM_MAX_CHUNKS = max(
    2, min(64, int(os.environ.get("STREAM_RESUME_WARM_MAX_CHUNKS", "12")))
)
# Speculative pre-roll was serial on one bot (3-6 s). Fetch its chunks on this
# many bots in parallel (each takes its own pool client).
STREAM_WARM_PARALLEL = max(
    1, min(8, int(os.environ.get("STREAM_WARM_PARALLEL", "4")))
)
# A film that was just uploaded/grabbed is very likely to be watched the same
# day, so warm a bigger head than a hover pre-roll: enough for the player's
# first buffer and the opening minutes straight from disk.
STREAM_NEW_WARM_HEAD_BYTES = max(
    0,
    min(
        512 * 1024 * 1024,
        int(os.environ.get("STREAM_NEW_WARM_HEAD_BYTES", str(32 * 1024 * 1024))),
    ),
)


def _get_media(message):
    """Get the media object from a message, trying video, document, audio."""
    return message.video or message.document or message.audio


class ChunkCache:
    """Per-video LRU cache for resolved chunks (1 MB each).

    The store is `cachebox` (https://github.com/awolverp/cachebox), a
    Rust-backed cache whose LRU is weighted by the real payload size, so the
    byte cap is exact and eviction is least-recently-*used* instead of FIFO —
    a backward seek reuses the chunks the player just left rather than the
    oldest ones. The wrapper only keeps hit/miss/eviction counters for
    ``/api/debug``; all storage and eviction bookkeeping lives in the
    extension.
    """

    def __init__(self, max_bytes: int = 2 * 1024 * 1024 * 1024):
        self._max = max_bytes
        self._hits = 0
        self._misses = 0
        self._evictions = 0
        try:
            self._cache = LRUCache(
                maxsize=max(1, max_bytes), getsizeof=lambda _key, value: len(value)
            )
        except Exception:  # pragma: no cover - broken extension build
            self._cache = None
            logger.warning("cachebox unavailable - the RAM chunk cache is disabled")

    def get(self, key: int) -> bytes | None:
        if self._cache is None:
            self._misses += 1
            return None
        data = self._cache.get(key)
        if data is not None:
            self._hits += 1
            return data
        self._misses += 1
        return None

    def put(self, key: int, data: bytes):
        if self._cache is None or not data:
            return
        if key in self._cache:
            return
        if len(data) > self._max:
            return
        entries_before = len(self._cache)
        try:
            self._cache.insert(key, data)
        except Exception:  # pragma: no cover - insertion race/overflow
            return
        # cachebox evicts LRU entries until the weighted total fits maxsize
        # again. One insert grows the entry count by at most one, so any
        # shortfall is exactly the number of chunks it dropped for us.
        self._evictions += max(0, entries_before + 1 - len(self._cache))

    def clear(self) -> int:
        if self._cache is None:
            return 0
        freed = self._cache.current_size()
        self._cache.clear()
        self._hits = 0
        self._misses = 0
        self._evictions = 0
        return freed

    @property
    def info(self) -> dict:
        size = self._cache.current_size() if self._cache is not None else 0
        chunks = len(self._cache) if self._cache is not None else 0
        return {
            "chunks": chunks,
            "size_mb": round(size / 1024 / 1024, 1),
            "max_mb": round(self._max / 1024 / 1024, 1),
            "hits": self._hits,
            "misses": self._misses,
            "evictions": self._evictions,
        }


class CacheManager:
    """Manages per-video ChunkCache instances.
    Each (chat_id, message_id) pair gets its own byte-capped LRU cache,
    so concurrent streams don't evict each other's backward seek data.
    """

    def __init__(self, per_video_max: int = 2 * 1024 * 1024 * 1024):
        self._caches: dict[tuple[int, int], ChunkCache] = {}
        self._per_video_max = per_video_max

    def get_cache(self, chat_id: int, message_id: int) -> ChunkCache:
        key = (chat_id, message_id)
        if key not in self._caches:
            self._caches[key] = ChunkCache(max_bytes=self._per_video_max)
        return self._caches[key]

    def remove(self, chat_id: int, message_id: int) -> int:
        """Drop one video's RAM cache and return the bytes freed.

        The TTL sweeper logs what it reclaimed, so this must return a number
        (it used to return ``None``, which made every eviction log line
        unreachable).
        """
        key = (chat_id, message_id)
        cache = self._caches.pop(key, None)
        return cache.clear() if cache is not None else 0

    def clear_all(self, exclude_keys: set[tuple[int, int]] | None = None) -> int:
        total = 0
        keys_to_clear = [
            k for k in self._caches if exclude_keys is None or k not in exclude_keys
        ]
        for key in keys_to_clear:
            total += self._caches.pop(key).clear()
        return total

    @property
    def per_video(self) -> list[dict]:
        result = []
        for (chat_id, message_id), cache in self._caches.items():
            info = cache.info
            result.append(
                {
                    "chat_id": chat_id,
                    "message_id": message_id,
                    "chunks": info["chunks"],
                    "size_mb": info["size_mb"],
                    "max_mb": info["max_mb"],
                    "hits": info["hits"],
                    "misses": info["misses"],
                    "evictions": info["evictions"],
                }
            )
        return sorted(result, key=lambda x: x["size_mb"], reverse=True)

    @property
    def info(self) -> dict:
        total_chunks = 0
        total_size = 0
        total_max = 0
        total_hits = 0
        total_misses = 0
        total_evictions = 0
        for cache in self._caches.values():
            i = cache.info
            total_chunks += i["chunks"]
            total_size += i["size_mb"]
            total_max += i["max_mb"]
            total_hits += i["hits"]
            total_misses += i["misses"]
            total_evictions += i["evictions"]
        return {
            "chunks": total_chunks,
            "size_mb": round(total_size, 1),
            "max_mb": round(total_max, 1),
            "hits": total_hits,
            "misses": total_misses,
            "evictions": total_evictions,
            # max_mb is the sum of every per-video cap ever created, so the
            # UI needs the count and the per-video cap to explain it.
            "caches": len(self._caches),
            "per_video_max_mb": round(self._per_video_max / 1024 / 1024, 1),
        }


_cache_manager = CacheManager(
    per_video_max=STREAM_RAM_PER_VIDEO_MB * 1024 * 1024
)  # RAM backward cache per video
_forward_streams: dict[
    tuple[int, int], dict
] = {}  # (chat_id, message_id) → live forward stream
_cache_finished_at: dict[
    tuple[int, int], float
] = {}  # (chat_id, msg_id) → monotonic when stream ended
CACHE_TTL = 1800  # 30 min cache retention after stream ends


# Disk cache total usage (bytes), cached internally by DiskChunkCache.used_bytes
# so status/diag polls don't stat every chunk on each request.
def _dc_disk_size() -> int:
    return _disk_cache.used_bytes()


# ── Auto-restart when all streams finish ─────────────────────────────
_pending_restart: asyncio.TimerHandle | None = None


def _cancel_restart():
    global _pending_restart
    if _pending_restart is not None:
        _pending_restart.cancel()
        _pending_restart = None


def _do_restart():
    global _pending_restart
    _pending_restart = None
    _forward_streams.clear()
    _cache_finished_at.clear()
    _prefetch_size.clear()
    _prefetch_hwm.clear()
    _prefetch_cursor.clear()
    _prefetch_last_activity.clear()
    _whole_warm_last_activity.clear()
    _refill_fail_streak.clear()
    freed = _cache_manager.clear_all()
    logger.warning(
        "No active streams — cleared %.1f MB from cache", freed / 1024 / 1024
    )


def _schedule_restart(delay: float = 900.0):
    global _pending_restart
    _cancel_restart()
    loop = asyncio.get_running_loop()
    _pending_restart = loop.call_later(delay, _do_restart)


def _evict_idle_ram_caches():
    """Enforce the CACHE_TTL retention policy: drop a movie's RAM cache once it
    has been idle for 30 min after its last stream ended.

    Previously nothing consumed _cache_finished_at, so under continuous traffic
    (no 15-min all-idle gap for _do_restart, no 65%+ memory for the OOM guard)
    every distinct movie streamed this boot kept up to STREAM_RAM_PER_VIDEO_MB
    of RAM for the whole session. Called from the periodic disk sweep."""
    now = time.monotonic()
    # Opportunistic prune of expired whole-warm markers (nothing else ever
    # removes them, so distinct videos accumulate for the life of the process).
    for key, done_at in list(_whole_warm_done.items()):
        if now - done_at > _WHOLE_WARM_DONE_TTL:
            _whole_warm_done.pop(key, None)
    for key, finished_at in list(_cache_finished_at.items()):
        if now - finished_at <= CACHE_TTL:
            continue
        # The timestamp may be stale from a PRIOR stream of the same movie: if a
        # new stream is active right now (seek / resume), keep its hot cache.
        # Composite key: the same message id in a different chat (diag route
        # with ?chat=) must not keep/evict the wrong movie's cache.
        if key in _forward_streams:
            continue
        _cache_finished_at.pop(key, None)
        freed = _cache_manager.remove(*key)
        if freed:
            logger.info(
                "RAM cache TTL evict: %s freed %.1f MB", key, freed / 1024 / 1024
            )


def get_forward_snapshot() -> list[dict]:
    # Prune stale entries (>8h since last update — a stream that ended without
    # its finally ever running, e.g. a hard server abort, would linger forever)
    now = time.monotonic()
    for key in list(_forward_streams.keys()):
        if now - _forward_streams[key].get("updated_at", 0) > 8 * 3600:
            _forward_streams.pop(key, None)
    result = []
    for key, info in list(_forward_streams.items()):
        futures = info.get("results", {})
        done = sum(1 for f in futures.values() if f.done())
        result.append(
            {
                "message_id": key[1],
                "chat_id": info["chat_id"],
                "prebuffer_mb": done,
                "max_mb": info.get("total_chunks", 2000),
            }
        )
    return result


from pyrogram import Client, raw
from pyrogram.file_id import FileId
from pyrogram.errors import (
    FileReferenceExpired,
    FileReferenceInvalid,
    AuthKeyUnregistered,
    AuthBytesInvalid,
)

from .telegram import clients, reconnect_client
from .config import get_settings
from .disk_cache import _disk_cache


# ── Bounded disk write-through ───────────────────────────────────────────────
# Disk is the authoritative cold tier; RAM is only a small hot layer. Writes are
# fire-and-forget but bounded: if more than _DISK_WRITE_MAX_PENDING writes are
# queued (e.g. disk stalled), further chunks are skipped rather than accumulating
# unbounded tasks that hold the chunk bytes in memory (would defeat the RAM
# bound). A dedicated small thread pool does the writes so the default asyncio
# executor (also used for latency-sensitive disk reads) is never saturated by a
# backlog of fire-and-forget chunk writes.
_disk_write_pending = 0
_DISK_WRITE_MAX_PENDING = 96
_disk_write_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="diskw")


def _schedule_disk_write(chat_id: int, message_id: int, chunk_idx: int, data: bytes):
    global _disk_write_pending
    if _disk_write_pending >= _DISK_WRITE_MAX_PENDING:
        return

    async def _do():
        global _disk_write_pending
        try:
            await asyncio.get_running_loop().run_in_executor(
                _disk_write_executor,
                _disk_cache.put,
                chat_id,
                message_id,
                chunk_idx,
                data,
            )
        finally:
            _disk_write_pending -= 1

    _disk_write_pending += 1
    asyncio.get_running_loop().create_task(_do())


# ── Ahead-prefetcher (fills L1 RAM + L2 disk ahead of the playhead) ────────────
# Follows the highest chunk the player has served ("hwm") and keeps pulling the
# next PREFETCH_MAX_AHEAD_CHUNKS (192 MB) into RAM + disk in the background so
# the player's *next* request is already cached. Throttled so concurrent live
# streams are never starved:
#   1. global Semaphore(2) across ALL users/movies,
#   2. per-client courtesy acquire (0.5s timeout) — busy bots are skipped,
#   3. load gate: pause only past STREAM_PREFETCH_MAX_STREAMS active streams
#      (gentler pacing below that), so concurrent streams still get headroom,
#   4. short fetch timeout per mini-batch (2 chunks) so a slow bot is released.
PREFETCH_MAX_AHEAD_CHUNKS = STREAM_PREFETCH_AHEAD_MB  # ~N MB ahead (1 MB chunks)
PREFETCH_BATCH_LIMIT = 2  # chunks per client hold (short)
PREFETCH_ACQUIRE_TIMEOUT = 0.5  # courtesy acquire on a client (s)
PREFETCH_FETCH_TIMEOUT = 5  # max seconds holding a client
PREFETCH_IDLE_TIMEOUT = 30  # stop prefetch 30s after playback stops
_YIELD_CHUNK_TIMEOUT = 30  # safety net: try a fresh single-chunk fetch
# if a chunk can't be resolved this long
_STALL_REFETCH_LIMIT = 3  # emergency refetches before aborting a
# stalled stream (each ~15s) — a transient
# Telegram slowdown must not truncate the
# response, but a dead DC can't hold the
# HTTP connection open forever.
_prefetch_semaphore = asyncio.Semaphore(STREAM_PREFETCH_CONCURRENCY)
_prefetch_ro = 0
_prefetch_tasks: dict[tuple[int, int], asyncio.Task] = {}
_prefetch_hwm: dict[tuple[int, int], int] = {}
_prefetch_cursor: dict[tuple[int, int], int] = {}
_prefetch_last_activity: dict[tuple[int, int], float] = {}
_prefetch_size: dict[tuple[int, int], int] = {}


_MEM_PRESSURE_RATIO = float(os.environ.get("STREAM_MEM_PRESSURE_RATIO", "0.6"))


def _process_rss_bytes() -> int:
    """Current RSS of THIS process (bytes) from /proc/self/statm."""
    try:
        with open("/proc/self/statm") as f:
            parts = f.read().split()
            pages = int(parts[1])
        return pages * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError):
        return 0


def _memory_pressure() -> bool:
    """True when this backend's own RSS exceeds _MEM_PRESSURE_RATIO of the cgroup
    limit. Measures ONLY the process the RAM caches live in: the container-wide
    cgroup is shared with unrelated processes (browsers, editors, CI), and using
    it used to stall the prefetcher whenever anything else used memory."""
    cur = _process_rss_bytes()
    if cur <= 0:
        # Fallback: container-wide cgroup current usage.
        for p in (
            "/sys/fs/cgroup/memory.current",
            "/sys/fs/cgroup/memory/memory.usage_in_bytes",
        ):
            try:
                with open(p) as f:
                    cur = int(f.read().strip())
                    break
            except (OSError, ValueError):
                continue
    if cur <= 0:
        return False
    mx = None
    for p in (
        "/sys/fs/cgroup/memory.max",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
    ):
        try:
            with open(p) as f:
                raw = f.read().strip()
            # cgroup v2 reports the literal "max" for no limit
            if raw == "max":
                continue
            v = int(raw)
            if 0 < v < 10**18:
                mx = v
                break
        except (OSError, ValueError):
            continue
    if mx is None:
        return False
    return cur > _MEM_PRESSURE_RATIO * mx


def _report_playhead(chat_id: int, message_id: int, chunk_idx: int):
    """Update the prefetch playhead (highest chunk served). Called by the yield
    loop on every yielded chunk. Restarts the prefetch task if it was cancelled
    by the idle timeout (e.g. the player paused and resumed)."""
    key = (chat_id, message_id)
    _prefetch_last_activity[key] = time.monotonic()
    _whole_warm_last_activity[key] = time.monotonic()
    prev = _prefetch_hwm.get(key, -1)
    if chunk_idx > prev:
        _prefetch_hwm[key] = chunk_idx
    cur = _prefetch_cursor.get(key, chunk_idx + 1)
    if chunk_idx >= cur:  # playhead passed the cursor — advance it
        _prefetch_cursor[key] = chunk_idx + 1
    elif cur - chunk_idx > STREAM_PREFETCH_RETARGET_CHUNKS:
        # Rewind / backward seek: abandon stale forward prefetch work at once
        # (NoBuf zombie-download cancellation) and refill around the new
        # playhead. Re-basing hwm keeps the read-ahead window honest.
        _prefetch_cursor[key] = chunk_idx + 1
        _prefetch_hwm[key] = chunk_idx
        logger.info(
            "Prefetch retarget: msg %d rewind %d -> %d",
            message_id,
            cur,
            chunk_idx + 1,
        )
    task = _prefetch_tasks.get(key)
    if task is None or task.done():
        size = _prefetch_size.get(key, 0)
        if size > 0:
            _prefetch_last_activity[key] = time.monotonic()
            _prefetch_tasks[key] = asyncio.create_task(_ahead_prefetch_loop(key, size))


async def _collect_ahead_batch(cl, msg, start_chunk: int, count: int) -> bytes:
    """Fetch up to ``count`` 1MB chunks starting at start_chunk (whole chunks).

    Uses one bounded GetFile per chunk instead of stream_media(limit=count),
    which would open `count` parallel requests and blow the global budget.
    """
    d = bytearray()
    async with _media_session_scope(cl, msg):
        # Ahead-prefetch is playback-critical (it is the next ~80 MB the viewer
        # will need), so it uses the live pool. Only the whole-file/tail/hover
        # warmers are demoted to the background pool.
        for i in range(count):
            part = await _raw_get_chunk(cl, msg, start_chunk + i)
            if not part:
                break
            d.extend(part)
            if len(part) < CHUNK_SIZE:
                break
    return bytes(d)


async def _prefetch_fetch_batch(
    chat_id: int, message_id: int, start_chunk: int, batch_end: int, cache
) -> int | None:
    """Fetch chunks [start_chunk..batch_end] from one free bot into RAM + disk.
    Returns the last chunk index written, or None if no bot was available."""
    global _prefetch_ro
    n = len(clients)
    if n == 0:
        return None
    start_idx = _prefetch_ro % n
    _prefetch_ro += 1
    for k in range(n):
        cl = clients[(start_idx + k) % n]
        if not getattr(cl, "is_connected", False):
            continue
        c_idx = getattr(cl, "pool_index", 0)
        sem = get_client_semaphore(c_idx)
        # get_messages is a lightweight RPC on the main session — do it OUTSIDE
        # the media-session semaphore so we never block a live stream's worker
        # while round-tripping to Telegram (workers follow the same pattern).
        try:
            msg = await asyncio.wait_for(
                _fetch_message(cl, chat_id, message_id), timeout=PREFETCH_FETCH_TIMEOUT
            )
        except asyncio.TimeoutError:
            continue
        except Exception as e:
            logger.warning("prefetch: get_messages failed on bot %d: %s", c_idx, e)
            continue
        if not msg:
            continue
        count = batch_end - start_chunk + 1  # caller bounds the batch size
        try:
            await asyncio.wait_for(sem.acquire(), timeout=PREFETCH_ACQUIRE_TIMEOUT)
        except asyncio.TimeoutError:
            continue  # bot busy serving a live stream — skip it
        try:
            data = await asyncio.wait_for(
                _collect_ahead_batch(cl, msg, start_chunk, count),
                timeout=PREFETCH_FETCH_TIMEOUT,
            )
            if not data:
                return None
            wrote = start_chunk
            for i in range(count):
                offset = i * CHUNK_SIZE
                if offset >= len(data):
                    break
                chunk = data[offset : offset + CHUNK_SIZE]
                cache.put(start_chunk + i, chunk)
                _schedule_disk_write(chat_id, message_id, start_chunk + i, chunk)
                wrote = start_chunk + i
            return wrote
        except asyncio.TimeoutError:
            return None
        except Exception as e:
            logger.warning("prefetch: bot %d fetch failed: %s", c_idx, e)
            return None
        finally:
            try:
                sem.release()
            except Exception:
                pass
    return None


def _prefetch_ahead_limit() -> int:
    """Effective prefetch-ahead window (only-lowers adaptive scaling).

    Full window normally; halved when recent chunk latency is poor (p90 over
    the last 32 chunks > 2 s) so speculative prefetch stops competing with
    live fetches exactly when Telegram/DC conditions degrade. Never raises
    above PREFETCH_MAX_AHEAD_CHUNKS.
    """
    if not _recent_chunk_latencies:
        return PREFETCH_MAX_AHEAD_CHUNKS
    ordered = sorted(_recent_chunk_latencies)
    p90 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.9))]
    if p90 > 2.0:
        return max(8, PREFETCH_MAX_AHEAD_CHUNKS // 2)
    return PREFETCH_MAX_AHEAD_CHUNKS


async def _ahead_prefetch_loop(key: tuple[int, int], file_size: int):
    chat_id, message_id = key
    total_chunks = (file_size + CHUNK_SIZE - 1) // CHUNK_SIZE
    this_task = asyncio.current_task()
    try:
        while True:
            try:
                # Load gate: past STREAM_PREFETCH_MAX_STREAMS concurrent streams,
                # stop pre-filling entirely (live fetches win the bots). Below
                # that, just pace gentler so live fetches usually win, but the
                # 2nd+ stream still gets buffer headroom from prefetch.
                active = len(_forward_streams)
                if active >= STREAM_PREFETCH_MAX_STREAMS:
                    await asyncio.sleep(0.5)
                    continue
                if active >= 2:
                    await asyncio.sleep(0.2)
                # RAM gate: stop pulling ahead (RAM+disk) when the box is
                # under pressure — the stream's own workers still serve chunks
                # on demand, so playback continues, we just stop pre-filling.
                if _memory_pressure():
                    await asyncio.sleep(1.0)
                    continue
                # Idle check FIRST: _do_restart() clears hwm/cursor externally,
                # and checking hwm first wedges this loop in a sleep-forever
                # branch that never reaches the idle break (task leak).
                if (
                    time.monotonic() - _prefetch_last_activity.get(key, 0)
                    > PREFETCH_IDLE_TIMEOUT
                ):
                    break
                hwm = _prefetch_hwm.get(key, -1)
                if hwm < 0:
                    await asyncio.sleep(0.5)
                    continue
                cur = _prefetch_cursor.get(key, hwm + 1)
                if cur > total_chunks - 1:
                    break
                if cur - hwm > _prefetch_ahead_limit():
                    await asyncio.sleep(0.5)
                    continue
                cache = _cache_manager.get_cache(chat_id, message_id)
                try:
                    on_disk = await asyncio.to_thread(
                        _disk_cache.contains, chat_id, message_id, cur
                    )
                except Exception:
                    on_disk = False
                if cache.get(cur) is not None or on_disk:
                    _prefetch_cursor[key] = cur + 1
                    continue
                # Adaptive batch size (priority-aware): a single viewer can
                # afford a slightly wider prefetch batch; with two viewers take
                # the minimum so live chunks win every bot slot race.
                batch_limit = PREFETCH_BATCH_LIMIT
                if len(_forward_streams) <= 1:
                    batch_limit = min(PREFETCH_BATCH_LIMIT + 1, 4)
                batch_end = min(cur + batch_limit - 1, total_chunks - 1)
                try:
                    await asyncio.wait_for(_prefetch_semaphore.acquire(), timeout=2.0)
                except asyncio.TimeoutError:
                    await asyncio.sleep(0.5)
                    continue
                try:
                    wrote = await _prefetch_fetch_batch(
                        chat_id, message_id, cur, batch_end, cache
                    )
                finally:
                    try:
                        _prefetch_semaphore.release()
                    except Exception:
                        pass
                if wrote is None:
                    await asyncio.sleep(0.5)  # no bot/capacity — back off
                else:
                    _prefetch_cursor[key] = wrote + 1
                await asyncio.sleep(0.2)  # brief pause so live fetches win the bots
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.warning("prefetch: loop error: %s", e)
                await asyncio.sleep(0.5)
    except asyncio.CancelledError:
        raise
    finally:
        # Only clear this task's own state. A restart from _report_playhead /
        # start_ahead_prefetch may have installed a NEW task for the same key
        # while this one was winding down; a blind pop would orphan that task
        # and trigger duplicate prefetch loops on the next playhead tick.
        if _prefetch_tasks.get(key) is this_task:
            _prefetch_tasks.pop(key, None)
            # The playhead bookkeeping belongs to the same incarnation: a new
            # task started for this key would have its own hwm/cursor set by
            # _report_playhead + start_ahead_prefetch, so popping them here
            # would stall the replacement loop (hwm < 0 -> sleep forever).
            _prefetch_hwm.pop(key, None)
            _prefetch_cursor.pop(key, None)
            _prefetch_last_activity.pop(key, None)


def start_ahead_prefetch(chat_id: int, message_id: int, file_size: int):
    """Start (or keep) the ahead-prefetch task for a movie. Idempotent."""
    key = (chat_id, message_id)
    task = _prefetch_tasks.get(key)
    if task is not None and not task.done():
        return
    if file_size <= 0:
        return
    _prefetch_size[key] = file_size
    _prefetch_last_activity[key] = time.monotonic()
    _prefetch_tasks[key] = asyncio.create_task(_ahead_prefetch_loop(key, file_size))


settings = get_settings()

logger = logging.getLogger("streamer")
logger.setLevel(logging.INFO)
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setLevel(logging.DEBUG)
    _h.setFormatter(logging.Formatter("streamer %(levelname)s: %(message)s"))
    logger.addHandler(_h)
    logger.propagate = False


# Global semaphores to limit concurrency per client across all streams
_client_semaphores = {}

# Serialize Telegram media-session establishment process-wide. When N concurrent
# streams ALL cold-start at once, each would otherwise perform its own
# auth.ImportAuthorization on its assigned bot simultaneously, flooding Telegram
# and stalling every stream at ~0 progress. By holding this lock across the first
# fetch that establishes a (client, dc) media session, only ONE auth import runs
# at a time; the rest wait, then reuse the established session (Pyrogram caches
# it in client.media_sessions[dc_id]).
_media_session_lock = asyncio.Lock()

# Set by telegram._warm_media_sessions() once the serial boot warm-up has
# finished (or been abandoned). A cold fetch waits (bounded) for this before
# establishing its own media session, so a stream that starts while the boot
# warm-up is still serializing auth does not race it and stall. Disk-resident
# chunks never wait: they don't touch a media session at all.
_media_sessions_warmed = asyncio.Event()
_WARMUP_WAIT = 5  # max seconds a cold fetch waits for the boot warm-up

# Circuit breaker: after a (client, dc) media session dies with
# AUTH_BYTES_INVALID / AUTH_KEY_UNREGISTERED, Telegram rate-limits fresh
# auth.ExportAuthorization/ImportAuthorization for that DC. Mark the DC degraded
# so every cold stream backs off (bounded) instead of stampeding a fresh auth
# attempt per batch. Re-establishment is still serialized by _media_session_lock.
_DC_AUTH_COOLDOWN = 30.0
_dc_auth_failure_until: dict[int, float] = {}


def _mark_dc_degraded(dc_id):
    if not dc_id:
        return
    deadline = time.monotonic() + _DC_AUTH_COOLDOWN
    if _dc_auth_failure_until.get(dc_id, 0) < deadline:
        _dc_auth_failure_until[dc_id] = deadline
        logger.warning(
            "DC %d media auth degraded, cooldown %.0fs", dc_id, _DC_AUTH_COOLDOWN
        )


async def _wait_dc_cooldown(dc_id):
    if not dc_id:
        return
    remaining = _dc_auth_failure_until.get(dc_id, 0) - time.monotonic()
    if remaining > 0:
        logger.warning("DC %d on media-auth cooldown, waiting %.0fs", dc_id, remaining)
        await asyncio.sleep(remaining)


def _msg_dc_id(msg):
    try:
        return FileId.decode(_get_media(msg).file_id).dc_id
    except Exception:
        return None


async def _dc_for(chat_id: int, message_id: int):
    """Resolve a file's DC id once (via the per-client message cache).

    Warmers use this to hand the pool a ``preferred_dc`` so chunks are fetched
    by bots whose media session for that DC is already warm, instead of
    randomly picking cold bots that queue serialized Export/Import auth
    (10-25 s) and often abort before the head window is cached.
    """
    for c in clients:
        if not getattr(c, "is_connected", False):
            continue
        try:
            msg = await _fetch_message(c, chat_id, message_id)
        except Exception:
            continue
        if msg:
            return _msg_dc_id(msg)
    return None


def _session_ready(cl, dc_id) -> bool:
    """True only when the cached media session has actually finished starting.

    Kurigram puts the Session into ``client.media_sessions`` BEFORE awaiting
    ``start()``. A timeout/cancel during that window leaves a dead entry that
    :meth:`Session.invoke` will wait on forever, so presence alone is NOT
    readiness.
    """
    if dc_id is None:
        return False
    try:
        sess = cl.media_sessions.get(dc_id)
    except Exception:
        return False
    if sess is None:
        return False
    ev = getattr(sess, "is_started", None)
    if ev is None:
        return True  # older Kurigram without the event: assume usable
    try:
        return bool(ev.is_set())
    except Exception:
        return True


def _drop_media_session(cl, dc_id) -> None:
    """Evict a (possibly half-started) media session and stop it in the
    background. Never blocks, so it is safe even on a cancellation path."""
    try:
        sess = cl.media_sessions.pop(dc_id, None)
    except Exception:
        return
    if sess is None:
        return

    async def _stop():
        try:
            await sess.stop()
        except Exception:
            pass

    try:
        asyncio.create_task(_stop())
    except Exception:
        pass


async def _get_started_session(cl, dc_id, start_timeout: float):
    """Return a fully-started media session, recreating a dead cached entry.

    Session creation/auth gets its own (generous) budget, separate from the
    short per-chunk timeout, and a timeout/cancel evicts the half-started entry
    so the next attempt can succeed instead of waiting on a dead session.
    """
    sess = None
    try:
        sess = cl.media_sessions.get(dc_id)
    except Exception:
        sess = None
    if sess is not None:
        ev = getattr(sess, "is_started", None)
        if ev is not None and ev.is_set():
            return sess
        _drop_media_session(cl, dc_id)
    try:
        return await asyncio.wait_for(
            cl.get_session(dc_id, is_media=True), timeout=start_timeout
        )
    except (asyncio.TimeoutError, asyncio.CancelledError):
        _drop_media_session(cl, dc_id)
        raise


@asynccontextmanager
async def _media_session_scope(cl, msg):
    """Context that serializes the creation of a (client, dc) media session.

    If the client already has a live media session for the message's DC, this is
    a no-op. Otherwise the caller enters a process-wide lock so that the cold
    auth.ImportAuthorization (which Telegram rate-limits) runs alone. During the
    boot window, wait (bounded) for the serial warm-up to finish first, so we
    never race it. If the DC is on the auth-failure cooldown, wait it out first
    so concurrent streams resume together instead of tripping the breaker again.
    """
    dc_id = _msg_dc_id(msg)
    if dc_id is None or _session_ready(cl, dc_id):
        yield
        return
    await _wait_dc_cooldown(dc_id)
    if not _media_sessions_warmed.is_set():
        try:
            await asyncio.wait_for(
                _media_sessions_warmed.wait(), timeout=_WARMUP_WAIT
            )
        except asyncio.TimeoutError:
            pass  # warm-up stuck on a bad DC — proceed anyway, lock still serializes
    acquired = False
    try:
        # Live outranks boot warm-up: don't queue behind a warm-up job (which can
        # hold the lock for its full per-probe timeout) longer than a few
        # seconds. If the lock is still busy, proceed anyway — a cold auth race
        # is cheaper than a 15 s batch stall for a viewer.
        try:
            await asyncio.wait_for(_media_session_lock.acquire(), timeout=6.0)
            acquired = True
        except asyncio.TimeoutError:
            pass
        # Establish the session INSIDE the lock, then RELEASE it before the
        # caller's chunk loop. The old code held the lock for the whole batch,
        # so one cold bot serialized every other bot's fetch behind its auth.
        await _get_started_session(cl, dc_id, STREAM_SESSION_START_TIMEOUT_S)
    finally:
        if acquired:
            try:
                _media_session_lock.release()
            except Exception:
                pass
    yield


# Background media-session warming for a non-primary DC. A cold bot's first
# GetFile has to pay ExportAuthorization/ImportAuthorization (10-25 s). The
# playback path now prefers warm bots, so cold bots must be warmed out-of-band:
# without this, a DC with only 4 warm bots would stay at 4 forever. One task per
# DC, strictly serialized, so it can never recreate an auth storm.
_dc_warm_tasks: dict[int, asyncio.Task] = {}


def _kick_dc_warm(dc_id, delay: float = 0.0) -> None:
    if dc_id is None:
        return
    task = _dc_warm_tasks.get(dc_id)
    if task is not None and not task.done():
        return
    _dc_warm_tasks[dc_id] = asyncio.create_task(
        _warm_dc_sessions(dc_id, delay)
    )


async def _warm_dc_sessions(dc_id, delay: float = 0.0) -> None:
    try:
        if delay > 0:
            await asyncio.sleep(delay)
        for cl in list(clients):
            if not getattr(cl, "is_connected", False):
                continue
            if _session_ready(cl, dc_id):
                continue
            try:
                async with _media_session_lock:
                    if _session_ready(cl, dc_id):
                        continue
                    await _get_started_session(
                        cl, dc_id, STREAM_SESSION_START_TIMEOUT_S
                    )
                logger.info(
                    "Background warm: dc %d bot %s ready",
                    dc_id,
                    getattr(cl, "pool_index", "?"),
                )
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.warning(
                    "Background warm: dc %d bot %s failed: %s",
                    dc_id,
                    getattr(cl, "pool_index", "?"),
                    e,
                )
                await asyncio.sleep(1.0)
            await asyncio.sleep(0.3)
    finally:
        _dc_warm_tasks.pop(dc_id, None)


# ── Bounded raw media fetch ──────────────────────────────────────────────────
# Telegram recommends a small pool of parallel connections per DC. Kurigram's
# stream_media()/get_file() already uses a media session, but fires up to eight
# GetFile requests per call and lets each client run `max_concurrent_transmissions`
# of those calls at once. With 14 bots that is >100 in-flight requests, which is
# what produced the "Request timed out" storm in production. The helpers below
# issue exactly ONE GetFile per 1 MiB chunk through a process-wide semaphore, and
# callers rotate to a different bot when one times out.
_media_inflight = asyncio.Semaphore(STREAM_MEDIA_INFLIGHT)
# Background priority pool — see STREAM_MEDIA_BG_INFLIGHT above.
_media_bg_inflight = asyncio.Semaphore(STREAM_MEDIA_BG_INFLIGHT)


def _input_location(message):
    """Return (FileId, InputDocumentFileLocation) for a streamed message."""
    fid = FileId.decode(_get_media(message).file_id)
    return fid, raw.types.InputDocumentFileLocation(
        id=fid.media_id,
        access_hash=fid.access_hash,
        file_reference=fid.file_reference,
        thumb_size=fid.thumbnail_size,
    )


# ── Single-flight chunk fetch (NoBuf download coordinator) ──────────────────
# Keyed by (chat_id, message_id, chunk_idx). When two callers want the SAME
# chunk — a live worker and the ahead-prefetcher, a seek overlapping an
# in-flight range, or the whole-file warmer catching up behind playback — the
# second caller joins the first GetFile instead of spending another bot slot.
# This is the per-chunk equivalent of NoBuf's ActiveDownload registry: duplicate
# Telegram calls for overlapping ranges are a major source of wasted bandwidth
# and FLOOD_WAITs on a seek-heavy player.
_chunk_flights: dict[tuple[int, int, int], asyncio.Future] = {}
# Refill breaker: a run of empty/short chunks from the same file means the
# media session or DC is degraded. Count it and let the retry path back off
# briefly instead of hammering Telegram with instant duplicate requests.
_refill_fail_streak: dict[tuple[int, int], int] = {}


def _chunk_flight_key(message, chunk_idx: int):
    try:
        chat_id = message.chat.id
        message_id = message.id
    except Exception:
        return None
    if chat_id is None or message_id is None:
        return None
    return (chat_id, message_id, chunk_idx)


def _note_refill(chat_id: int, message_id: int, ok: bool) -> None:
    key = (chat_id, message_id)
    if ok:
        _refill_fail_streak.pop(key, None)
    else:
        _refill_fail_streak[key] = _refill_fail_streak.get(key, 0) + 1


async def _refill_backoff(chat_id: int, message_id: int) -> None:
    """Brief exponential pause after repeated empty chunks for one file."""
    n = _refill_fail_streak.get((chat_id, message_id), 0)
    if n >= 3:
        await asyncio.sleep(min(0.4 * (2 ** (n - 3)), 3.0))


async def _raw_get_chunk(
    cl,
    message,
    chunk_idx: int,
    timeout: float | None = None,
    background: bool = False,
    dedupe: bool = True,
) -> bytes:
    """Single-flight wrapper around one bounded GetFile call.

    Concurrent requests for the same (file, chunk) share one Telegram RPC.
    A joining caller is bounded by the same timeout and falls back to fetching
    itself if the leader is cancelled or fails, so a dead leader never wedges
    playback. See ``_chunk_flights`` above.

    ``dedupe=False`` forces an independent fetch. Recovery paths (alt-bot retry,
    emergency refetch) use it so they genuinely race a *different* bot instead
    of joining the stuck request they are trying to replace.
    """
    if timeout is None:
        timeout = STREAM_MEDIA_REQUEST_TIMEOUT_S
    if not dedupe:
        return await _raw_get_chunk_direct(
            cl, message, chunk_idx, timeout=timeout, background=background
        )
    key = _chunk_flight_key(message, chunk_idx)
    if key is None:
        return await _raw_get_chunk_direct(
            cl, message, chunk_idx, timeout=timeout, background=background
        )
    existing = _chunk_flights.get(key)
    if existing is not None and not existing.done():
        task = asyncio.current_task()
        try:
            return await asyncio.wait_for(
                asyncio.shield(existing), timeout=timeout
            )
        except asyncio.CancelledError:
            # Only propagate a cancellation aimed at THIS waiter. A cancelled
            # leader should not cancel us — fall through and fetch ourselves.
            if task is not None and getattr(task, "cancelling", lambda: 0)() > 0:
                raise
        except Exception:
            pass  # leader failed/timed out — fetch on our own client
    loop = asyncio.get_running_loop()
    fut = loop.create_future()
    _chunk_flights[key] = fut
    try:
        data = await _raw_get_chunk_direct(
            cl, message, chunk_idx, timeout=timeout, background=background
        )
        if not fut.done():
            fut.set_result(data)
        return data
    except asyncio.CancelledError:
        if not fut.done():
            fut.cancel()
        raise
    except BaseException as e:
        if not fut.done():
            fut.set_exception(e)
            try:
                fut.exception()  # avoid "exception was never retrieved" noise
            except Exception:
                pass
        raise
    finally:
        if _chunk_flights.get(key) is fut:
            _chunk_flights.pop(key, None)


async def _raw_get_chunk_direct(
    cl, message, chunk_idx: int, timeout: float | None = None, background: bool = False
) -> bytes:
    """Fetch one 1 MiB chunk with a single upload.GetFile RPC.

    One request per call (never Kurigram's internal 8-deep prefetch), and the
    request holds the process-wide in-flight budget. Raises the typed Pyrogram
    errors (FileReference*, AuthBytesInvalid, AuthKeyUnregistered) unchanged so
    the existing recovery paths still trigger. CDN files fall back to
    stream_media, which performs the redirect + decryption dance.

    ``background`` draws from the reserved background pool instead of the live
    pool, so warming can never starve playback.
    """
    if timeout is None:
        timeout = STREAM_MEDIA_REQUEST_TIMEOUT_S
    fid, location = _input_location(message)
    gate = _media_bg_inflight if background else _media_inflight
    # Session creation/auth is deliberately OUTSIDE the short per-chunk
    # timeout and evicts a half-started entry on failure (see
    # _get_started_session). It must also be OUTSIDE the in-flight gate: a
    # cold (client, DC) auth can legitimately take up to
    # STREAM_SESSION_START_TIMEOUT_S (25 s), and holding a global GetFile
    # slot for that whole wait starves live fetches that never touch auth.
    # Only the actual GetFile RPC is capped by the gate below.
    session = await _get_started_session(
        cl, fid.dc_id, max(timeout, STREAM_SESSION_START_TIMEOUT_S)
    )
    async with gate:
        try:
            async with asyncio.timeout(timeout):
                # Time ONLY the GetFile transfer, not cold auth/get_session —
                # the latter is a one-off per (bot, DC) and would otherwise
                # poison the throughput scoreboard with 8-9 s "slow" samples.
                t0 = time.perf_counter()
                # sleep_threshold=3 (not 60): short floods are absorbed inside
                # the RPC, but a real FLOOD_WAIT must RAISE so the pool can
                # cool this bot down (report_failure below) instead of the
                # scheduler flying blind while this slot sleeps it off.
                # Session *creation* keeps its own tolerance — this only
                # scopes the media chunk RPC.
                r = await session.invoke(
                    raw.functions.upload.GetFile(
                        location=location,
                        offset=chunk_idx * CHUNK_SIZE,
                        limit=CHUNK_SIZE,
                    ),
                    sleep_threshold=3,
                )
                elapsed = time.perf_counter() - t0
        except asyncio.TimeoutError:
            # Do NOT stop the media session here. It is shared by every chunk
            # on this bot, and Kurigram runs the RPC in a shielded future, so
            # stopping it cancels OTHER workers' in-flight requests too
            # ("Session stopped before an answer arrived") and cascaded into
            # 60-100 s batches. Let the waiter fail and the worker retry on a
            # different bot; the shielded request completes on its own.
            raise
        except Exception as e:
            flood_s = flood_wait_seconds(e)
            if flood_s is not None:
                # Report the cooldown and fail THIS chunk fast (empty), so the
                # caller retries on another bot while this one cools down —
                # instead of sleeping through the flood holding a gate slot.
                try:
                    get_client_pool().report_failure(
                        getattr(cl, "pool_index", 0),
                        flood_wait=flood_s,
                        error=f"FLOOD_WAIT_{flood_s}",
                    )
                except Exception:
                    pass
                logger.warning(
                    "FLOOD_WAIT %ss on bot %s chunk %d — cooled down, rotating",
                    flood_s,
                    getattr(cl, "pool_index", "?"),
                    chunk_idx,
                )
                try:
                    _note_refill(message.chat.id, message.id, False)
                except Exception:
                    pass
                return b""
            raise
    if isinstance(r, raw.types.upload.File):
        data = bytes(r.bytes or b"")
        if data:
            _record_chunk_timing(cl, elapsed, len(data))
        try:
            _note_refill(message.chat.id, message.id, bool(data))
        except Exception:
            pass
        return data
    if isinstance(r, raw.types.upload.FileCdnRedirect):
        # Rare for channel files; let Kurigram handle CDN auth + AES-CTR.
        # Bound it: this runs INSIDE the in-flight gate, so an unbounded
        # stream_media() on a wedged CDN session would pin a live-pool slot
        # forever (no timeout surrounded it before).
        buf = bytearray()
        async with asyncio.timeout(max(timeout, STREAM_CHUNK_TIMEOUT_S)):
            async for part in cl.stream_media(message, limit=1, offset=chunk_idx):
                buf.extend(part)
        return bytes(buf)
    try:
        _note_refill(message.chat.id, message.id, False)
    except Exception:
        pass
    return b""


# ── Adaptive scheduler: per-bot throughput + latency hedging ────────────────
# Cold starts and mid-play stalls are almost always TAIL latency: one bot/DC
# peering is slow while the other nine are fine. The original design only
# reacted after the full 10 s request timeout. This layer measures per-bot
# throughput, prefers the fastest bots for a file's DC, and — for playback
# critical chunks — races a duplicate request on a second warm bot if the
# first has not answered within an adaptive deadline (Google "tail at scale"
# hedged requests). The loser is abandoned; the winner is cached normally.
def _env_flag(name: str, default: str = "1") -> bool:
    return os.environ.get(name, default).strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
        "",
    )


STREAM_HEDGE = _env_flag("STREAM_HEDGE", "1")
STREAM_HEDGE_DELAY_S = max(
    0.5, float(os.environ.get("STREAM_HEDGE_DELAY_S", "1.5"))
)
STREAM_HEDGE_MAX_DELAY_S = max(
    STREAM_HEDGE_DELAY_S,
    float(os.environ.get("STREAM_HEDGE_MAX_DELAY_S", "2.5")),
)
STREAM_HEDGE_MAX = max(1, int(os.environ.get("STREAM_HEDGE_MAX", "4")))
# Seeks further than this from the prefetch cursor retarget immediately instead
# of finishing stale forward work (NoBuf zombie-download cancellation).
STREAM_PREFETCH_RETARGET_CHUNKS = max(
    8, int(os.environ.get("STREAM_PREFETCH_RETARGET_CHUNKS", "48"))
)
_hedge_sem = asyncio.Semaphore(STREAM_HEDGE_MAX)
_recent_chunk_latencies: deque[float] = deque(maxlen=32)
# Simple counters for /debug so hedging can be verified in production without
# log spam. ``attempts`` counts hedges that actually reached Telegram,
# ``wins`` counts those that beat the primary request.
_hedge_stats = {"attempts": 0, "wins": 0}


def _record_chunk_timing(cl, elapsed: float, nbytes: int) -> None:
    _recent_chunk_latencies.append(elapsed)
    try:
        get_client_pool().report_timing(
            getattr(cl, "pool_index", None), elapsed, nbytes
        )
    except Exception:
        pass


def _hedge_delay() -> float:
    """Adaptive hedge deadline: 2x the recent p90 chunk latency, clamped."""
    if not _recent_chunk_latencies:
        return STREAM_HEDGE_DELAY_S
    ordered = sorted(_recent_chunk_latencies)
    p90 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.9))]
    return max(
        STREAM_HEDGE_DELAY_S, min(STREAM_HEDGE_MAX_DELAY_S, p90 * 2.0)
    )


async def _hedge_fetch(
    chat_id: int,
    message_id: int,
    dc_id: int | None,
    chunk_idx: int,
    exclude: int | None,
    timeout: float,
):
    """Fetch one chunk on a DIFFERENT warm bot, racing the primary request.

    Returns bytes on success, ``None`` if no alternate warm bot is free. Bounded
    by a tiny acquire timeout and the global hedge budget, so a burst of seeks
    can never recreate the old request storm.
    """
    if dc_id is None:
        return None
    try:
        await asyncio.wait_for(_hedge_sem.acquire(), timeout=0.05)
    except asyncio.TimeoutError:
        return None
    try:
        pool = get_client_pool()
        async with pool.use_client(
            timeout=0.5, preferred_dc=dc_id, exclude=exclude
        ) as (alt_cl, alt_idx):
            # Only hedge onto a bot already warm for this DC: a cold auth would
            # queue behind the primary's session lock and gain nothing.
            if not _session_ready(alt_cl, dc_id):
                return None
            try:
                alt_msg = await asyncio.wait_for(
                    _fetch_message(alt_cl, chat_id, message_id), timeout=2.0
                )
            except asyncio.TimeoutError:
                return None
            if not alt_msg:
                return None
            _hedge_stats["attempts"] += 1
            data = await _raw_get_chunk(
                alt_cl, alt_msg, chunk_idx, timeout=timeout, dedupe=False
            )
            if data:
                try:
                    pool.report_success(alt_idx)
                except Exception:
                    pass
            return data
    except Exception:
        return None
    finally:
        try:
            _hedge_sem.release()
        except Exception:
            pass


# Limit total concurrent streams. Each stream holds up to STREAM_INFLIGHT_MB of
# resolved 1 MB chunks awaiting yield plus a small RAM backward cache; the bulk
# of data lives on the disk tier. With STREAM_MAX_CONCURRENT=4 and the default
# RAM profile (~24 MB cache + ~96 MB in-flight + shared prefetch), worst case is
# ~1 GB of hot RAM — safe on the ~3 GB production box.
_stream_semaphore = asyncio.Semaphore(STREAM_MAX_CONCURRENT)


class ClientPoolEmpty(Exception):
    """No connected client available in the pool."""

    pass


class SourceMessageGone(Exception):
    """Set on chunk futures when the source Telegram message is unretrievable.
    Aborts the stream loudly instead of yielding empty chunks — the client
    would otherwise receive a short body against the advertised length with
    no error anywhere."""


class ClientPool:
    """Weighted-least-loaded client assignment pool.

    Tracks active workers, success rate (EMA), and flood-wait cooldown
    per client. Assigns by highest score: connected(+100) - active(x10)
    - remaining_cooldown(x100) - (1-success_rate)(x50).
    """

    def __init__(self, clients: list):
        self._clients = clients
        self._active: dict[int, int] = {}
        self._cooldown: dict[int, float] = {}  # monotonic deadline
        self._success: dict[int, float] = {}  # EMA success rate
        # Per-bot counters for the System room. The EMA above is for scoring;
        # these are raw counts so an operator can see a bot that has been
        # failing for a while instead of only a smoothed percentage.
        self._successes: dict[int, int] = {}
        self._failures: dict[int, int] = {}
        self._last_error: dict[int, str] = {}
        # (client index, dc id) -> monotonic time the media session was proven
        # warm. Used both for DC affinity when picking a worker and for the
        # per-bot health table.
        self._dc_warm: dict[tuple[int, int], float] = {}
        # Per-bot throughput scoreboard (EWMA MB/s and seconds/chunk). Feeds the
        # scheduler so chunks go to the bots that are actually fast for this
        # file's DC right now, not merely the least loaded.
        self._mbps: dict[int, float] = {}
        self._rtt: dict[int, float] = {}
        self._lock = asyncio.Lock()

    def _get_active(self, idx: int) -> int:
        return self._active.get(idx, 0)

    def _any_warm(self, dc_id) -> bool:
        """True if any connected bot already has a started media session."""
        for client in self._clients:
            if getattr(client, "is_connected", False) and _session_ready(
                client, dc_id
            ):
                return True
        return False

    def _score(self, idx: int, preferred_dc: int | None = None) -> float:
        client = self._clients[idx]
        if not client.is_connected:
            return float("-inf")
        score = 100.0  # base for being connected
        score -= self._get_active(idx) * 10.0
        remaining = max(0, self._cooldown.get(idx, 0) - time.monotonic())
        score -= remaining * 100.0  # heavy penalty while in cooldown
        score -= (1 - self._success.get(idx, 0.5)) * 50.0
        # DC affinity: a bot whose media session for this file's DC is already
        # genuinely started skips the auth/ImportAuthorization round-trip that
        # a cold bot pays (10-25 s, serialized behind the global session lock).
        # Reward warm bots, and when at least one warm bot exists, push cold
        # bots to the back: in production a seek fanned out to 6 cold bots,
        # each queued on auth, and the batch budget expired before they got a
        # first chunk. The penalty is below one active-worker step per bot, so
        # cold bots are still picked once the warm ones are saturated.
        if preferred_dc is not None:
            if _session_ready(client, preferred_dc):
                score += 15.0
            elif self._any_warm(preferred_dc):
                score -= 45.0
        # Throughput affinity: reward bots that have recently returned chunks
        # fast, and mildly penalise high per-chunk latency. The bonus is kept
        # BELOW one active-worker penalty (10) so the scheduler still spreads
        # load across bots — it only breaks ties toward the fastest one instead
        # of concentrating every chunk on a single "best" bot.
        mbps = self._mbps.get(idx)
        if mbps is not None:
            score += min(mbps, 20.0) * 0.4
        rtt = self._rtt.get(idx)
        if rtt is not None:
            score -= min(rtt, 4.0) * 1.0
        # Do NOT floor at 1.0: a bot in a long flood cooldown scores hugely
        # negative, and flooring collapsed every penalised bot to the same
        # 1.0, so acquire()'s first-wins tie-break funnelled all work onto
        # bot 0 even when bot 0 was the cooled-down one. Returning the raw
        # score keeps penalised bots *available* as a last resort (acquire
        # accepts any finite score) while preserving least-bad ordering.
        return score

    def mark_dc_warm(self, idx: int, dc_id: int | None) -> None:
        if dc_id is None:
            return
        self._dc_warm[(idx, dc_id)] = time.monotonic()

    async def acquire(
        self,
        timeout: float = 30.0,
        preferred_dc: int | None = None,
        exclude: int | None = None,
    ):
        """Acquire the best available client. Raises ClientPoolEmpty if none.

        ``exclude`` skips one client index. Used when a chunk just timed out on
        that bot: the retry must land on a different bot, not the same one.
        """
        deadline = time.monotonic() + timeout
        while True:
            async with self._lock:
                best_idx = -1
                best_score = float("-inf")
                for i in range(len(self._clients)):
                    if exclude is not None and i == exclude:
                        continue
                    s = self._score(i, preferred_dc)
                    if s > best_score:
                        best_score = s
                        best_idx = i
                if best_idx >= 0 and best_score != float("-inf"):
                    self._active[best_idx] = self._get_active(best_idx) + 1
                    return self._clients[best_idx], best_idx
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ClientPoolEmpty("No connected client available")
            await asyncio.sleep(min(0.5, remaining))

    def release(self, idx: int):
        # Deliberately synchronous and lock-free: acquire() is the only writer
        # that can race, and it never yields between reading and incrementing,
        # so a plain decrement is atomic on the event loop. More importantly,
        # a cancelled worker (client disconnect, worker drain) can have its
        # ``finally`` interrupted at an ``await`` — which used to skip the
        # decrement and leak ``active`` on that bot forever (seen as a stuck
        # active=1 after a mobile seek). No await means the release cannot be
        # cancelled halfway.
        current = self._get_active(idx)
        if current > 0:
            self._active[idx] = current - 1

    def report_success(self, idx: int):
        rate = self._success.get(idx, 0.5)
        # EMA: alpha=0.3
        self._success[idx] = 0.3 * 1.0 + 0.7 * rate
        self._successes[idx] = self._successes.get(idx, 0) + 1

    def report_failure(self, idx: int, flood_wait: int = 0, error: str | None = None):
        rate = self._success.get(idx, 0.5)
        self._success[idx] = 0.3 * 0.0 + 0.7 * rate
        self._failures[idx] = self._failures.get(idx, 0) + 1
        if error:
            self._last_error[idx] = error[:160]
        if flood_wait > 0:
            deadline = time.monotonic() + min(max(flood_wait * 2, 30), 300)
            existing = self._cooldown.get(idx, 0)
            # Don't shorten existing cooldown
            if existing < deadline:
                self._cooldown[idx] = deadline

    def report_timing(self, idx: int | None, elapsed: float, nbytes: int) -> None:
        """Record one successful chunk fetch for the throughput scoreboard."""
        if idx is None or elapsed <= 0 or nbytes <= 0:
            return
        mbps = (nbytes / 1048576.0) / elapsed
        prev_mbps = self._mbps.get(idx)
        self._mbps[idx] = mbps if prev_mbps is None else 0.7 * prev_mbps + 0.3 * mbps
        prev_rtt = self._rtt.get(idx)
        self._rtt[idx] = (
            elapsed if prev_rtt is None else 0.7 * prev_rtt + 0.3 * elapsed
        )

    def should_hedge(self, idx: int | None) -> bool:
        """True when the primary bot is a known tail-latency risk.

        Hedging every chunk duplicated ~40% of fetches for no latency gain.
        Race another bot only when this primary is below the pool median
        throughput or above the p75 RTT; unknown/cold bots keep hedging so a
        new bot still gets raced until it has a sample.
        """
        if idx is None:
            return True
        my_mbps = self._mbps.get(idx)
        my_rtt = self._rtt.get(idx)
        if my_mbps is None or my_rtt is None:
            return True
        mbps = sorted(v for v in self._mbps.values() if v > 0)
        rtt = sorted(v for v in self._rtt.values() if v > 0)
        if len(mbps) >= 3 and my_mbps < mbps[len(mbps) // 2]:
            return True
        if len(rtt) >= 4 and my_rtt > rtt[min(len(rtt) - 1, int(len(rtt) * 0.75))]:
            return True
        return False

    def snapshot(self) -> list[dict]:
        """Per-bot health for ``/stats`` and the System room."""
        now = time.monotonic()
        rows = []
        for i, client in enumerate(self._clients):
            dc_warm = [
                dc for (idx, dc), ts in self._dc_warm.items()
                if idx == i and now - ts < 1800
            ]
            rows.append(
                {
                    "index": i,
                    "connected": bool(client.is_connected),
                    "active": self._get_active(i),
                    "success_rate": round(self._success.get(i, 0.5) * 100, 1),
                    "successes": self._successes.get(i, 0),
                    "failures": self._failures.get(i, 0),
                    "cooldown_s": round(max(0.0, self._cooldown.get(i, 0) - now), 1),
                    "dc_warm": sorted(dc_warm),
                    "mbps": round(self._mbps.get(i, 0.0), 1),
                    "rtt_ms": round(self._rtt.get(i, 0.0) * 1000, 0),
                    "last_error": self._last_error.get(i),
                }
            )
        return rows

    @asynccontextmanager
    async def use_client(
        self,
        timeout: float = 30.0,
        preferred_dc: int | None = None,
        exclude: int | None = None,
    ):
        client, idx = await self.acquire(timeout, preferred_dc, exclude)
        try:
            yield client, idx
        finally:
            self.release(idx)


# Lazy module-level pool instance
_client_pool: ClientPool | None = None


def get_client_pool() -> ClientPool:
    global _client_pool
    if _client_pool is None:
        _client_pool = ClientPool(clients)
    return _client_pool


def get_client_semaphore(client_index: int) -> asyncio.Semaphore:
    if client_index not in _client_semaphores:
        # Use the configured concurrency limit
        _client_semaphores[client_index] = asyncio.Semaphore(
            settings.telegram_client_concurrency
        )
    return _client_semaphores[client_index]


# Per-client reconnection lock: prevents concurrent reconnect racing with in-flight RPCs
_client_reconnect_locks: dict[int, asyncio.Lock] = {}


def get_client_reconnect_lock(client_index: int) -> asyncio.Lock:
    if client_index not in _client_reconnect_locks:
        _client_reconnect_locks[client_index] = asyncio.Lock()
    return _client_reconnect_locks[client_index]


def _is_auth_bytes_invalid(e) -> bool:
    """True for Pyrogram AuthBytesInvalid (400 AUTH_BYTES_INVALID)."""
    return is_auth_bytes_invalid(e)


async def _invalidate_media_sessions(client, dc_id=None):
    """Drop Pyrogram's cached media sessions for a client.

    Pyrogram caches the media session in ``client.media_sessions[dc_id]``
    BEFORE the cross-DC auth export succeeds; if the export fails with
    AUTH_BYTES_INVALID it stops the session but leaves the poisoned entry
    cached, so every later stream_media on that DC reuses dead auth bytes.
    Clearing the cache forces a fresh ExportAuthorization on the next call.

    Also trips the per-DC auth cooldown so concurrent cold streams back off
    instead of immediately hammering auth again.
    """
    try:
        sessions = getattr(client, "media_sessions", {})
        for dc, sess in list(sessions.items()):
            _mark_dc_degraded(dc_id or dc)
            try:
                await sess.stop()
            except Exception:
                pass
        sessions.clear()
    except Exception:
        pass


# ── Chunk fetch helpers ────────────────────────────────────────────────────────

# ── Byte-accurate stream (GDrive) ───────────────────────────────────────────────


async def _byte_accurate_file_stream(
    client, message, file_size: int, offset_start: int, offset_end: int
):
    """Download a byte range via Kurigram's native get_file.

    Kurigram handles the media session (cached per DC, warm at boot), CDN
    redirects (FileCdnRedirect → temporary CDN session → decrypt → hash verify),
    and the per-client concurrency semaphore internally — so GDrive downloads
    get the same CDN + session-reuse performance as streaming. Only this
    wrapper adds byte-exact trimming of the 1MB chunks to the requested range.
    Yields (byte_offset, chunk_data) tuples.
    """
    media = _get_media(message)
    if not media:
        raise ValueError("Message has no streamable media")
    file_id_obj = FileId.decode(media.file_id)
    dc_id = file_id_obj.dc_id

    CHUNK = 1024 * 1024
    start_chunk = offset_start // CHUNK
    total_chunks = (offset_end - offset_start + CHUNK - 1) // CHUNK

    def _trim(part: bytes, byte_offset: int):
        if byte_offset < offset_start:
            part = part[offset_start - byte_offset :]
            byte_offset = offset_start
        if byte_offset + len(part) > offset_end:
            part = part[: offset_end - byte_offset]
        return byte_offset, part

    async def _pump(fid, limit_chunks):
        nonlocal start_chunk
        async for part in client.get_file(
            fid, file_size=file_size, limit=limit_chunks, offset=start_chunk
        ):
            byte_offset, part = _trim(part, start_chunk * CHUNK)
            if part:
                yield byte_offset, bytes(part)
            start_chunk += 1

    try:
        async for item in _pump(file_id_obj, total_chunks):
            yield item
    except (FileReferenceExpired, FileReferenceInvalid):
        refreshed = await _fetch_message(
            client, message.chat.id, message.id, force=True
        )
        refreshed_media = _get_media(refreshed) if refreshed else None
        if not refreshed_media:
            return
        remaining = total_chunks - (start_chunk - offset_start // CHUNK)
        if remaining <= 0:
            return
        refreshed_fid = FileId.decode(refreshed_media.file_id)
        async for item in _pump(refreshed_fid, remaining):
            yield item
    except Exception as _e:
        if is_stale_session(_e):
            client.media_sessions.pop(dc_id, None)
            logger.warning("Evicted stale session for DC %d (%s)", dc_id, str(_e)[:50])
        raise


# ── Prefetch ───────────────────────────────────────────────────────────────────

# Everything cached for one (bot, chat, message): the Message itself plus the
# force-refresh bookkeeping. cachebox owns the whole record, so the lock,
# throttle stamp and poison flag can never outlive or lag behind the message
# they belong to — the previous version kept four containers that had to be
# pruned in lockstep by hand, and a key that fell out of one but not the others
# either leaked or served a dead file reference.
#
# Entries expire after _MSG_CACHE_TTL (matching the old per-entry age check) and
# the cap bounds memory: ~4k Message objects, tens of MB worst case. No sweep
# loop — cachebox expires lazily on access and evicts the oldest on insert.
#
# Fetching the same (chat, message) repeatedly — once in the route, once per
# worker, once per prefetch batch — triggers Telegram FLOOD_WAIT on getMessages
# under load (e.g. concurrent seeks). File references are per-client and valid
# for ~1h, so a short per-client cache is safe.
_MSG_CACHE_TTL = 60.0
_MSG_CACHE_MAX = 4096
_MSG_REFRESH_MIN_INTERVAL = 15.0
# FILE_REFERENCE_EXPIRED can hit several batches of the same stream at once;
# without serialization each would issue its own get_messages RPC and re-fetch
# the batch — a flood-wait / refresh storm. The per-entry lock coalesces
# concurrent force refetches; the min-interval throttle stops repeat force
# refetches of the same (bot, chat, message) from hammering Telegram (a fresh
# reference is valid ~1h, so one per window is enough).
_msg_cache: TTLCache = TTLCache(maxsize=_MSG_CACHE_MAX, global_ttl=_MSG_CACHE_TTL)


class _MsgEntry:
    """Cached Message and its refresh state for one (bot, chat, message)."""

    __slots__ = ("msg", "fetched", "lock", "last_force", "poisoned")

    def __init__(self) -> None:
        self.msg = None
        # Distinguishes "never fetched" from "fetched, Telegram returned None"
        # — a missing message is cached for the TTL exactly like the old code
        # did, instead of being re-requested on every chunk batch.
        self.fetched = False
        self.lock = asyncio.Lock()
        self.last_force = 0.0
        self.poisoned = False


def _msg_entry(key: tuple[int, int, int]) -> "_MsgEntry":
    """Cache entry for *key*, creating it (with its lock) when absent/expired."""
    entry = _msg_cache.get(key)
    if entry is None:
        entry = _msg_cache.setdefault(key, _MsgEntry())
    return entry


def _mark_msg_poisoned(client, chat_id: int, message_id: int) -> None:
    """Record that a file-reference error invalidated this (bot, chat, message).
    A subsequent throttled force-refetch will then actually hit Telegram for a
    fresh reference instead of returning the dead cached Message."""
    key = (getattr(client, "pool_index", 0), chat_id, message_id)
    _msg_entry(key).poisoned = True


async def _fetch_message(client, chat_id: int, message_id: int, force: bool = False):
    """get_messages with a short per-client TTL cache. Pass ``force`` to bypass
    the cache (e.g. after FILE_REFERENCE_INVALID / auth errors need a fresh ref).
    Concurrent force refetches of the same (bot, chat, message) are coalesced
    behind a per-key lock and throttled to one per _MSG_REFRESH_MIN_INTERVAL."""
    key = (getattr(client, "pool_index", 0), chat_id, message_id)
    entry = _msg_entry(key)
    if force:
        async with entry.lock:
            now = time.monotonic()
            if now - entry.last_force < _MSG_REFRESH_MIN_INTERVAL:
                # Throttled: reuse the cached Message unless it is the dead one
                # that produced the FILE_REFERENCE error.
                if entry.fetched and not entry.poisoned:
                    return entry.msg
            entry.last_force = now
            entry.poisoned = False
            entry.msg = await client.get_messages(chat_id, message_id)
            entry.fetched = True
            return entry.msg
    if entry.fetched:
        return entry.msg
    # Double-checked locking: without it, N concurrent first-touch callers
    # (workers + prefetcher + warmers for the same file) each issued their own
    # get_messages RPC, inviting FLOOD_WAIT. The first fetches under the lock;
    # the rest re-check and reuse the result.
    async with entry.lock:
        if entry.fetched:
            return entry.msg
        entry.msg = await client.get_messages(chat_id, message_id)
        entry.fetched = True
        return entry.msg


async def prefetch_first_batch(client, message, from_bytes: int = 0):
    """Fire-and-forget: start caching the first batch before the generator runs."""
    media = _get_media(message) if message else None
    if not media:
        return
    file_size = media.file_size
    if from_bytes >= file_size:
        return
    chat_id = message.chat.id
    message_id = message.id
    CHUNK_SIZE = 1024 * 1024
    start_chunk = from_bytes // CHUNK_SIZE
    cache = _cache_manager.get_cache(chat_id, message_id)
    if cache.get(start_chunk) is not None:
        return
    # Cold tier: already on disk? Then the stream's own workers will serve it
    # lazily — do NOT hit Telegram and hold a bot for a redundant fetch. This
    # also stops N concurrent requests from each warming the same 10MB.
    try:
        if await asyncio.to_thread(
            _disk_cache.contains, chat_id, message_id, start_chunk
        ):
            return
    except Exception:
        pass
    # Bound concurrent first-batch warmers across ALL users (they share the same
    # Telegram bots). If the bots are busy serving live streams or other warmers,
    # skip — the stream's workers fetch on demand anyway.
    try:
        await asyncio.wait_for(_prefetch_semaphore.acquire(), timeout=2.0)
    except asyncio.TimeoutError:
        return
    try:
        # Prefer the client the caller picked (prefetch_by_ids chooses a helper
        # to keep bot 0 free for forward/storage ops); fall back to the first
        # connected client if the passed one is unavailable.
        prefetch_client = (
            client
            if (client is not None and client.is_connected)
            else next((c for c in clients if c.is_connected), None)
        )
        if not prefetch_client:
            return
        c_idx = getattr(prefetch_client, "pool_index", 0)
        sem = get_client_semaphore(c_idx)
        msg = await _fetch_message(prefetch_client, chat_id, message_id)
        if not msg:
            return
        async with sem:
            # Per-batch time cap so a slow bot is released rather than held.
            t0 = time.monotonic()
            async with _media_session_scope(prefetch_client, msg):
                for _ in range(BATCH_SIZE):
                    data = await _raw_get_chunk(prefetch_client, msg, start_chunk)
                    if not data:
                        break
                    cache.put(start_chunk, data)
                    _schedule_disk_write(chat_id, message_id, start_chunk, data)
                    start_chunk += 1
                    if time.monotonic() - t0 > 8:
                        break
    except Exception as e:
        if _is_auth_bytes_invalid(e):
            raise  # let prefetch_by_ids retry on a different client
        pass  # best-effort: swallow everything else
    finally:
        try:
            _prefetch_semaphore.release()
        except Exception:
            pass


async def prefetch_first_batch_safe(client, message, from_bytes: int = 0):
    """Best-effort wrapper for fire-and-forget prefetch tasks: swallows all
    errors (incl. AuthBytesInvalid) so they never surface as unhandled
    task exceptions."""
    try:
        await prefetch_first_batch(client, message, from_bytes)
    except asyncio.CancelledError:
        raise
    except Exception:
        pass


async def prefetch_by_ids(chat_id: int, message_id: int, from_bytes: int = 0):
    """Fire-and-forget: warm the chunk cache for a file by chat/message id.

    Used before the player issues its first GET (e.g. right after a grab, or on
    the HEAD request the player sends to resolve the file size), so the first
    batch is already cached and playback starts from cache instead of waiting
    on the first Telegram fetch.

    Prefers a helper bot over the main bot (bot 0 is busy with forward/storage
    ops) and retries on another connected client if the first one fails with
    AUTH_BYTES_INVALID or a stale media session.
    """
    connected = [c for c in clients if c.is_connected]
    if not connected:
        return
    # Prefer a bot already warm for this file's DC, then helpers over bot 0.
    # Running the serial first-batch prefetch on a cold bot queues the whole
    # HEAD->GET handoff behind serialized session auth (10-25 s).
    dc_id = await _dc_for(chat_id, message_id)
    ordered = sorted(
        connected,
        key=lambda c: (
            not _session_ready(c, dc_id) if dc_id is not None else False,
            getattr(c, "pool_index", 0) == 0,
        ),
    )
    for prefetch_client in ordered:
        try:
            c_idx = getattr(prefetch_client, "pool_index", 0)
            get_client_semaphore(
                c_idx
            )  # ensure it exists; get_messages needs no slot (see below)
            # get_messages is an RPC on the main session — no need to hold the
            # media-session semaphore for it (and the cache avoids flood-waits).
            msg = await _fetch_message(prefetch_client, chat_id, message_id)
            if not msg:
                return
            await prefetch_first_batch(prefetch_client, msg, from_bytes)
            return
        except asyncio.CancelledError:
            raise
        except Exception as e:
            if _is_auth_bytes_invalid(e):
                await _invalidate_media_sessions(prefetch_client)
                logger.warning(
                    "prefetch: bot %d AUTH_BYTES_INVALID, trying next client", c_idx
                )
                continue
            logger.warning("prefetch: bot %d failed: %s", c_idx, e)
            break  # non-auth errors are not client-specific; stop


# ── Main streaming generator ───────────────────────────────────────────────────


async def _warm_one_chunk(cl, msg, chat_id: int, message_id: int, chunk_idx: int) -> bool:
    """Fetch one 1 MiB chunk straight into the RAM+disk cache (no client)."""
    sem = get_client_semaphore(getattr(cl, "pool_index", 0))
    try:
        await asyncio.wait_for(sem.acquire(), timeout=STREAM_SEM_WAIT_TIMEOUT_S)
    except asyncio.TimeoutError:
        return False
    try:
        async with _media_session_scope(cl, msg):
            data = await _raw_get_chunk(
                cl, msg, chunk_idx, timeout=STREAM_CHUNK_TIMEOUT_S, background=True
            )
        if not data:
            return False
        _cache_manager.get_cache(chat_id, message_id).put(chunk_idx, data)
        _schedule_disk_write(chat_id, message_id, chunk_idx, data)
        return True
    except Exception:
        return False
    finally:
        sem.release()


async def warm_file_cache(
    chat_id: int,
    message_id: int,
    file_size: int,
    head_bytes: int | None = None,
    tail_bytes: int | None = None,
    resume_start: int | None = None,
    yield_to_live: bool = True,
) -> int:
    """Pre-roll a film's chunks into the disk cache.

    Safe to call without a viewer: it takes pool clients, skips chunks the
    disk already holds, and never starts the HTTP stream. Returns how many
    chunks were fetched.

    ``resume_start`` (byte offset of the saved watch position) makes the warm
    useful for "Continue watching": a mid-file window is fetched instead of a
    header the player may never ask for. Chunks are pulled in parallel across
    ``STREAM_WARM_PARALLEL`` bots and the whole warm aborts the moment a real
    playback stream appears.

    ``yield_to_live=False`` (new uploads/grabs) keeps warming at background
    priority even while another film is playing: background fetches draw from
    the separate ``_media_bg_inflight`` gate, so live playback still wins, but
    the new film's head window actually lands before its first viewer arrives.
    """
    if not file_size or file_size <= 0:
        return 0
    # A live viewer outranks speculative pre-roll (hover or boot). Playback is
    # already served by the ahead-prefetcher; running head/tail probes at the
    # same time just steals bot slots and DC bandwidth.
    if _forward_streams and yield_to_live:
        return 0
    chunk = 1024 * 1024
    head_bytes = _PREROLL_HEAD_BYTES if head_bytes is None else head_bytes
    tail_bytes = _PREROLL_TAIL_BYTES if tail_bytes is None else tail_bytes
    total_chunks = (file_size + chunk - 1) // chunk
    head_n = min(total_chunks, max(1, (int(head_bytes) + chunk - 1) // chunk))
    tail_n = min(
        max(0, total_chunks - head_n),
        max(0, (int(tail_bytes) + chunk - 1) // chunk),
    )

    if resume_start is not None and file_size > 0:
        # Warm an ~8 MiB window starting where the viewer stopped. Add the
        # container header and the tail index when there is budget left, so
        # both the resume range and the player's metadata reads are covered.
        first = min(total_chunks - 1, max(0, int(resume_start) // chunk))
        wanted = list(
            range(first, min(total_chunks, first + STREAM_RESUME_WARM_CHUNKS))
        )
        cap = STREAM_RESUME_WARM_MAX_CHUNKS
        if 0 not in wanted and len(wanted) < cap:
            wanted.insert(0, 0)
        if (total_chunks - 1) not in wanted and len(wanted) < cap:
            wanted.append(total_chunks - 1)
    else:
        wanted = list(range(0, head_n))
        if tail_n:
            wanted.extend(range(total_chunks - tail_n, total_chunks))
    wanted = list(dict.fromkeys(wanted))  # dedupe when the file is tiny

    # Fetch on bots already warm for this file's DC (see _dc_for): cold bots
    # would serialize on the media-session lock and the warm often aborted
    # with an empty head window.
    dc_id = await _dc_for(chat_id, message_id)

    touched = 0
    queue: asyncio.Queue[int] = asyncio.Queue()
    for idx_chunk in wanted:
        queue.put_nowait(idx_chunk)
    lock = asyncio.Lock()

    async def _worker():
        nonlocal touched
        while True:
            # A real stream always outranks speculative warm (unless this is
            # an explicit new-file warm running at background priority).
            if _forward_streams and yield_to_live:
                return
            try:
                idx_chunk = queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            try:
                present = await asyncio.to_thread(
                    _disk_cache.contains, chat_id, message_id, idx_chunk
                )
            except Exception:
                present = False
            if present:
                continue
            try:
                async with get_client_pool().use_client(
                    timeout=5, preferred_dc=dc_id
                ) as (wcl, _):
                    # File references are account-bound: each bot must fetch
                    # its own Message or Telegram rejects the chunk with
                    # FILE_REFERENCE_INVALID (which used to leave only the
                    # first bot's chunk warm).
                    wmsg = await _fetch_message(wcl, chat_id, message_id)
                    if not wmsg:
                        return
                    if await _warm_one_chunk(
                        wcl, wmsg, chat_id, message_id, idx_chunk
                    ):
                        async with lock:
                            touched += 1
            except ClientPoolEmpty:
                return
            except Exception as e:
                logger.debug(
                    "warm_file_cache chunk %s/%s/%d failed: %s",
                    chat_id,
                    message_id,
                    idx_chunk,
                    e,
                )

    workers = [
        asyncio.create_task(_worker())
        for _ in range(min(STREAM_WARM_PARALLEL, max(1, len(wanted))))
    ]
    if workers:
        await asyncio.gather(*workers, return_exceptions=True)

    if touched:
        try:
            await asyncio.to_thread(_disk_cache.touch, chat_id, message_id)
        except Exception:
            pass
        logger.info(
            "Pre-roll warmed %d chunk(s) for msg %d (head %.1f MB, tail %.1f MB, resume %s)",
            touched,
            message_id,
            head_bytes / 1024 / 1024,
            tail_bytes / 1024 / 1024,
            f"{resume_start / 1024 / 1024:.0f} MB" if resume_start else "-",
        )
    return touched


_warm_tasks: dict[tuple[int, int], asyncio.Task] = {}


def warm_file_cache_background(
    chat_id: int,
    message_id: int,
    file_size: int,
    resume_start: int | None = None,
) -> None:
    """Fire-and-forget pre-roll, deduped per (chat, message)."""
    key = (chat_id, message_id)
    task = _warm_tasks.get(key)
    if task is not None and not task.done():
        return

    async def _run():
        try:
            await warm_file_cache(
                chat_id, message_id, file_size, resume_start=resume_start
            )
        except Exception:
            pass
        finally:
            _warm_tasks.pop(key, None)

    _warm_tasks[key] = asyncio.create_task(_run())


def warm_new_file_background(chat_id: int, message_id: int, file_size: int) -> None:
    """Warm a film that was just added to the library.

    New content is the most likely thing to be watched that day, so instead of
    waiting for a hover or a play we pull a generous head window (plus the
    container header and tail index) into the disk tier immediately, then hand
    the rest of the film to the whole-file warmer. Both steps are background
    priority and abort/pause as soon as a real viewer needs the bots, so this
    never competes with playback.
    """
    if not file_size or file_size <= 0:
        return
    key = (chat_id, message_id)
    task = _warm_tasks.get(key)
    if task is not None and not task.done():
        return

    async def _run():
        try:
            # Establish media sessions for this file's DC on more bots in the
            # background, so the first playback fans out over warm bots
            # instead of paying serialized cold auth on the critical path.
            try:
                dc_id = await _dc_for(chat_id, message_id)
                if dc_id is not None:
                    _kick_dc_warm(dc_id, delay=0.0)
            except Exception:
                pass
            head = (
                min(STREAM_NEW_WARM_HEAD_BYTES, file_size)
                if STREAM_NEW_WARM_HEAD_BYTES
                else None
            )
            await warm_file_cache(
                chat_id, message_id, file_size, head_bytes=head, yield_to_live=False
            )
        except Exception:
            pass
        finally:
            _warm_tasks.pop(key, None)
        # The head is on disk now; keep filling the rest while the bots are
        # idle so a later seek in today's new film is also a disk read.
        try:
            start_whole_file_warm(chat_id, message_id, file_size)
        except Exception:
            pass

    _warm_tasks[key] = asyncio.create_task(_run())


# ── NoBuf-style whole-file warmer + tail index ───────────────────────────────
# Playback already warms a ~PREFETCH_AHEAD window ahead of the playhead. The
# whole-file warmer keeps pulling the REST of the film, sequentially, into the
# disk tier. Once it finishes, any seek in the film and the next open are pure
# disk reads. It is:
#   * deduped per file (one task),
#   * background-priority (own GetFile budget, never the live pool),
#   * paused while a second live stream exists (2 viewers is the design point),
#   * stopped when the film has been idle for STREAM_WHOLE_WARM_IDLE_S,
#   * disk-only (the RAM hot layer stays for playback).
_whole_warm_tasks: dict[tuple[int, int], asyncio.Task] = {}
_whole_warm_last_activity: dict[tuple[int, int], float] = {}
_whole_warm_done: dict[tuple[int, int], float] = {}
_WHOLE_WARM_DONE_TTL = 3600
_tail_index_tasks: dict[tuple[int, int], asyncio.Task] = {}


def start_whole_file_warm(
    chat_id: int, message_id: int, file_size: int, start_chunk: int = 0
) -> None:
    """Start (or keep) the whole-file disk warmer. Idempotent."""
    if not STREAM_WHOLE_WARM or not file_size or file_size <= 0:
        return
    key = (chat_id, message_id)
    task = _whole_warm_tasks.get(key)
    if task is not None and not task.done():
        return
    if time.monotonic() - _whole_warm_done.get(key, 0) < _WHOLE_WARM_DONE_TTL:
        return  # already fully warmed recently
    _whole_warm_last_activity[key] = time.monotonic()
    _whole_warm_tasks[key] = asyncio.create_task(
        _whole_file_warm_loop(key, file_size, max(0, start_chunk))
    )


async def _whole_file_warm_loop(key: tuple[int, int], file_size: int, start_chunk: int):
    chat_id, message_id = key
    total = (file_size + CHUNK_SIZE - 1) // CHUNK_SIZE
    this_task = asyncio.current_task()
    pool = get_client_pool()
    dc_id = await _dc_for(chat_id, message_id)
    # Leave the window ahead of the playhead to the ahead-prefetcher, which is
    # playhead-aware. The whole-file pass starts beyond it, then wraps to the
    # part of the film before the playhead so a later open from the start is
    # also a disk read.
    skip = max(1, (STREAM_PREFETCH_AHEAD_MB * 1024 * 1024) // CHUNK_SIZE)
    first_start = min(start_chunk + skip, total)
    passes = [range(first_start, total)]
    if first_start > 0:
        passes.append(range(0, first_start))
    warmed = 0
    completed = False
    try:
        for pass_range in passes:
            for cur in pass_range:
                if _whole_warm_tasks.get(key) is not this_task:
                    return
                # Load / memory / idle gates.
                while True:
                    if (
                        time.monotonic() - _whole_warm_last_activity.get(key, 0)
                        > STREAM_WHOLE_WARM_IDLE_S
                    ):
                        logger.info(
                            "Whole-file warm paused idle: msg %d at %d/%d",
                            message_id,
                            cur,
                            total,
                        )
                        return
                    if len(_forward_streams) > STREAM_WHOLE_WARM_MAX_STREAMS:
                        await asyncio.sleep(2.0)
                        continue
                    # Yield to any viewer of a DIFFERENT film, and to a second
                    # concurrent viewer. The warmer only runs when this film is
                    # the sole thing being watched, or when nobody is watching.
                    active = set(_forward_streams.keys())
                    if active and (len(active) > 1 or key not in active):
                        await asyncio.sleep(2.0)
                        continue
                    if _memory_pressure():
                        await asyncio.sleep(2.0)
                        continue
                    # Only fetch far-ahead chunks once the playhead's own
                    # read-ahead window is comfortably full. Otherwise the
                    # warmer competes with the buffer the viewer is about to
                    # need — the exact stall this whole design must avoid.
                    if (
                        _prefetch_hwm.get(key, -1) >= 0
                        and _prefetch_cursor.get(key, 0)
                        < _prefetch_hwm.get(key, 0) + 32
                    ):
                        await asyncio.sleep(1.0)
                        continue
                    break
                try:
                    if await asyncio.to_thread(
                        _disk_cache.contains, chat_id, message_id, cur
                    ):
                        continue
                except Exception:
                    pass
                data = None
                for _attempt in range(2):
                    try:
                        async with pool.use_client(
                            timeout=5.0, preferred_dc=dc_id
                        ) as (wcl, widx):
                            wmsg = await _fetch_message(wcl, chat_id, message_id)
                            if not wmsg:
                                return
                            async with _media_session_scope(wcl, wmsg):
                                data = await _raw_get_chunk(
                                    wcl,
                                    wmsg,
                                    cur,
                                    timeout=STREAM_CHUNK_TIMEOUT_S,
                                    background=True,
                                )
                            if data:
                                pool.report_success(widx)
                    except asyncio.CancelledError:
                        raise
                    except ClientPoolEmpty:
                        await asyncio.sleep(2.0)
                        break
                    except Exception as e:
                        logger.debug(
                            "whole-warm msg %d chunk %d attempt %d: %s",
                            message_id,
                            cur,
                            _attempt + 1,
                            e,
                        )
                    if data:
                        break
                    await asyncio.sleep(0.5)
                if data:
                    try:
                        await asyncio.to_thread(
                            _disk_cache.put, chat_id, message_id, cur, data
                        )
                        warmed += 1
                        if warmed % 200 == 0:
                            logger.info(
                                "Whole-file warm progress: msg %d, %d chunk(s)",
                                message_id,
                                warmed,
                            )
                    except Exception:
                        pass
                # Aggressive when the box is idle, gentle while someone watches.
                await asyncio.sleep(
                    0.05 if not _forward_streams else STREAM_WHOLE_WARM_DELAY_S
                )
        completed = True
    except asyncio.CancelledError:
        raise
    except Exception as e:
        logger.debug("whole-warm msg %d stopped: %s", message_id, e)
    finally:
        if _whole_warm_tasks.get(key) is this_task:
            _whole_warm_tasks.pop(key, None)
            _whole_warm_last_activity.pop(key, None)
        if completed:
            _whole_warm_done[key] = time.monotonic()
        if warmed:
            logger.info(
                "Whole-file warm: msg %d, %d chunk(s) written to disk",
                message_id,
                warmed,
            )


async def _warm_index_tail(chat_id: int, message_id: int, file_size: int) -> None:
    """Warm the file's tail (MP4 moov / MKV cues) and report what it found."""
    if not file_size or file_size <= 0:
        return
    first = max(0, (file_size - STREAM_TAIL_INDEX_BYTES) // CHUNK_SIZE)
    last = (file_size - 1) // CHUNK_SIZE
    pool = get_client_pool()
    dc_id = await _dc_for(chat_id, message_id)
    wrote = 0
    for cur in range(first, last + 1):
        try:
            if await asyncio.to_thread(
                _disk_cache.contains, chat_id, message_id, cur
            ):
                continue
        except Exception:
            pass
        for _attempt in range(2):
            try:
                async with pool.use_client(timeout=5.0, preferred_dc=dc_id) as (cl, idx):
                    msg = await _fetch_message(cl, chat_id, message_id)
                    if not msg:
                        return
                    async with _media_session_scope(cl, msg):
                        data = await _raw_get_chunk(
                            cl,
                            msg,
                            cur,
                            timeout=STREAM_CHUNK_TIMEOUT_S,
                            background=True,
                        )
                if data:
                    await asyncio.to_thread(
                        _disk_cache.put, chat_id, message_id, cur, data
                    )
                    wrote += 1
                    break
            except asyncio.CancelledError:
                raise
            except ClientPoolEmpty:
                return
            except Exception:
                await asyncio.sleep(0.5)
    if wrote:
        try:
            tail = bytearray()
            for cur in range(first, last + 1):
                part = await asyncio.to_thread(
                    _disk_cache.get, chat_id, message_id, cur
                )
                if part:
                    tail.extend(part)
            found = [
                name
                for name, marker in (
                    ("moov", b"moov"),
                    ("cues", b"Cues"),
                    ("seekhead", b"SeekHead"),
                )
                if marker in tail
            ]
            logger.info(
                "Tail index warmed %d chunk(s) for msg %d (%s)",
                wrote,
                message_id,
                ", ".join(found) if found else "no index marker",
            )
        except Exception:
            logger.info("Tail index warmed %d chunk(s) for msg %d", wrote, message_id)


def _spawn_tail_index_warm(chat_id: int, message_id: int, file_size: int) -> None:
    """Fire-and-forget, deduped tail-index warm."""
    if not STREAM_TAIL_INDEX_BYTES or file_size <= 0:
        return
    key = (chat_id, message_id)
    task = _tail_index_tasks.get(key)
    if task is not None and not task.done():
        return

    async def _run():
        try:
            await _warm_index_tail(chat_id, message_id, file_size)
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        finally:
            _tail_index_tasks.pop(key, None)

    _tail_index_tasks[key] = asyncio.create_task(_run())


async def parallel_stream_generator(
    initial_message,
    offset: int,
    length: int,
    chunk_size: int = 1024 * 1024,
    concurrency: int = None,
    request=None,
    disable_prefetch: bool = False,
):
    """
    Fetch file chunks in parallel using the client pool.
    Each worker uses its own client and fetches its own Message object
    to avoid cross-bot FILE_REFERENCE_INVALID errors.
    """
    if concurrency is None:
        concurrency = max(1, sum(1 for c in clients if c.is_connected))

    start_chunk = offset // chunk_size
    end_chunk = (offset + length - 1) // chunk_size
    total_chunks = end_chunk - start_chunk + 1
    if disable_prefetch:
        # Download ranges are split into STREAM_DOWNLOAD_BATCH_SIZE batches;
        # spawning one worker per connected bot makes the extras acquire a
        # client just to find an empty queue.
        batches = (total_chunks + STREAM_DOWNLOAD_BATCH_SIZE - 1) // STREAM_DOWNLOAD_BATCH_SIZE
        concurrency = min(concurrency, max(1, batches))

    # Cold-DC fan-out cap: every bot must independently auth to a DC it has no
    # warm media session on, and Telegram rate-limits that auth. Spawning one
    # worker per connected bot meant N serialized auths before any chunk
    # arrived. Until at least one session is warm, use a small fan-out; once
    # warm, the pool's DC affinity spreads chunks across the warm bots.
    _start_dc = _msg_dc_id(initial_message)
    if _start_dc is not None:
        warm_count = sum(1 for c in clients if _session_ready(c, _start_dc))
        if warm_count == 0:
            cold_cap = max(
                1, int(os.environ.get("STREAM_COLD_DC_CONCURRENCY", "3"))
            )
            concurrency = min(concurrency, cold_cap)
            # Let the first few bots establish the session, then pull the rest
            # in from the background. Live chunks only use bots that are warm
            # by then, so this costs the viewer nothing.
            _kick_dc_warm(_start_dc, delay=8.0)
        elif warm_count < len(clients):
            _kick_dc_warm(_start_dc, delay=1.0)

    chat_id = initial_message.chat.id
    message_id = initial_message.id

    # Pre-create Futures for ordered yielding
    loop = asyncio.get_running_loop()
    results = {(start_chunk + i): loop.create_future() for i in range(total_chunks)}

    # Cancel any pending auto-restart — a new stream just started
    _cancel_restart()

    # Register forward stream for monitor (done futures = prebuffer depth).
    # Keep a reference so the finally-block only removes THIS registration —
    # a seek can start a second generator on the same message_id (overwriting
    # this entry); a blind pop would unregister the newer stream and make the
    # monitor + restart-scheduler think no stream is active.
    _backpressure = CappedSemaphore(STREAM_INFLIGHT_MB)  # ~200 MB in-flight per stream
    # Chunk indices whose future was resolved WITH a backpressure permit.
    # RAM/disk-cache hits and emergency refetches resolve chunks without
    # acquiring one; the yield loop must only release for permit holders,
    # otherwise every cache-served chunk frees a permit a worker is still
    # holding for an unresolved chunk and STREAM_INFLIGHT_MB stops bounding
    # resolved-but-unyielded data.
    _permit_held: set[int] = set()
    _forward_stream = {
        "chat_id": chat_id,
        "results": results,
        "total_chunks": total_chunks,
        "updated_at": time.monotonic(),
    }
    _forward_streams[(chat_id, message_id)] = _forward_stream

    async def _resolve_chunk_now(chunk_idx: int, data: bytes) -> bool:
        """Resolve a chunk future, acquiring a backpressure permit ONLY when we
        actually transition it not-done → done. Re-fetched chunks that another
        attempt already resolved (batch retries after FileReferenceExpired etc.)
        skip the acquire so every permit stays paired with a yield-loop release;
        otherwise refetch storms silently drain the in-flight budget."""
        if chunk_idx not in results:
            return False
        future = results[chunk_idx]
        if future.done():
            return False
        await _backpressure.acquire()
        _permit_held.add(chunk_idx)
        try:
            future.set_result(data)
            return True
        except asyncio.InvalidStateError:
            _permit_held.discard(chunk_idx)
            _backpressure.release()
            return False

    # Keep this movie alive on disk while it is streaming (TTL counts from the
    # last touch, i.e. "30 min after the active stream ends"), and start the
    # ahead-prefetcher that fills RAM + disk before the player asks.
    try:
        await asyncio.to_thread(_disk_cache.touch, chat_id, message_id)
    except Exception:
        pass
    _media = _get_media(initial_message)
    # A download is fetched as many parallel range requests; the 80 MB
    # read-ahead prefetcher would just compete with those ranges for bots, so
    # skip it when the caller marked the request as a download.
    if not disable_prefetch:
        start_ahead_prefetch(chat_id, message_id, _media.file_size if _media else 0)
        # NoBuf-style: continue pulling the whole film into the disk tier in the
        # background and make sure the tail index is local, so later seeks and
        # the next open are disk reads. Both are background-priority and paused
        # by load; they never delay this stream's own fetches.
        start_whole_file_warm(
            chat_id,
            message_id,
            _media.file_size if _media else 0,
            start_chunk,
        )
        _spawn_tail_index_warm(
            chat_id,
            message_id,
            _media.file_size if _media else 0,
        )

    # Check backward cache — pre-set futures for already-cached chunks
    video_cache = _cache_manager.get_cache(chat_id, message_id)
    cache_hits = 0
    for chunk_idx in range(start_chunk, end_chunk + 1):
        cached = video_cache.get(chunk_idx)
        if cached is not None:
            results[chunk_idx].set_result(cached)
            cache_hits += 1

    # Disk cold tier: serve chunks previously written to disk (survives restarts).
    # Disk-resident chunks are NOT pre-loaded into RAM (a full-movie range would
    # burst the whole file into memory); they are resolved lazily, one chunk at a
    # time, inside the yield loop. Only chunks missing from BOTH RAM and disk are
    # queued to the Telegram fetch workers.
    disk_resident: set[int] = set()

    def _scan_disk_resident() -> set[int]:
        # One directory scan builds the set of disk-resident chunk indices;
        # membership checks are then O(1) in memory. Offloaded to a thread
        # anyway so even this single scan never blocks the event loop.
        found: set[int] = set()
        present = _disk_cache.chunk_indices(chat_id, message_id)
        for chunk_idx in range(start_chunk, end_chunk + 1):
            if results[chunk_idx].done():
                continue
            if chunk_idx in present:
                found.add(chunk_idx)
        return found

    disk_resident = await asyncio.to_thread(_scan_disk_resident)
    cache_hits += len(disk_resident)

    # Rebuild uncached ranges now that RAM + disk-served chunks are covered.
    uncached_ranges = []
    range_start = None
    for chunk_idx in range(start_chunk, end_chunk + 1):
        if results[chunk_idx].done() or chunk_idx in disk_resident:
            if range_start is not None:
                uncached_ranges.append((range_start, chunk_idx - 1))
                range_start = None
        else:
            if range_start is None:
                range_start = chunk_idx
    if range_start is not None:
        uncached_ranges.append((range_start, end_chunk))

    if cache_hits:
        logger.info(
            "%d/%d cached (%d ranges)", cache_hits, total_chunks, len(uncached_ranges)
        )
    else:
        logger.debug("No cache: fetching %d", total_chunks)

    # Task queue with batch ranges — only uncached chunks
    task_queue = asyncio.Queue()
    # Cold starts and seeks used to wait on ONE bot for the whole first batch,
    # so time-to-first-byte tracked a single connection's throughput (~1 MB
    # per round-trip). Split the first chunks at the (re)start position into
    # one-chunk batches so several bots fetch them concurrently; everything
    # after the head keeps the larger BATCH_SIZE for efficient steady state.
    START_PARALLEL = max(1, min(8, int(os.environ.get("STREAM_START_PARALLEL", "3"))))
    # Telegram RPCs occasionally hang for 20-30 s on ONE bot while every other
    # bot is fine; that single slow chunk used to set the whole cold-start
    # latency. Queue the very first chunk more than once so two bots race for
    # it — the first future resolution wins and the duplicate is discarded
    # (_resolve_chunk_now returns False once the future is done).
    START_HEDGE = max(1, min(3, int(os.environ.get("STREAM_START_HEDGE", "1"))))
    # A download range should use several bots instead of the playback
    # batching (one 8 MiB range = one batch = one bot). Keep the head split
    # and large batches for playback, where a single stream benefits from the
    # start hedge and fewer RPCs.
    batch_size = STREAM_DOWNLOAD_BATCH_SIZE if disable_prefetch else BATCH_SIZE
    for rstart, rend in uncached_ranges:
        if not disable_prefetch and rstart == start_chunk and START_PARALLEL > 1:
            head_end = min(rend, rstart + START_PARALLEL - 1)
            for chunk_idx in range(rstart, head_end + 1):
                for _ in range(START_HEDGE if chunk_idx == rstart else 1):
                    task_queue.put_nowait((chunk_idx, chunk_idx))
            rstart = head_end + 1
        for batch_start in range(rstart, rend + 1, batch_size):
            batch_end = min(batch_start + batch_size - 1, rend)
            task_queue.put_nowait((batch_start, batch_end))

    async def _get_chunk_hedged(chunk_idx, cl, msg, dc_id, timeout):
        """Playback-critical chunk fetch with adaptive tail-latency hedging.

        Runs the normal bounded fetch; if it has not answered within the
        adaptive deadline (2x recent p90, clamped) and the DC session is warm,
        races a duplicate on another warm bot and returns whichever lands first.
        Only used by the playback/batch path — never by background warmers.
        """
        if (
            not STREAM_HEDGE
            or dc_id is None
            or not _session_ready(cl, dc_id)
            or not get_client_pool().should_hedge(getattr(cl, "pool_index", None))
        ):
            return await _raw_get_chunk(cl, msg, chunk_idx, timeout=timeout)
        primary = asyncio.create_task(
            _raw_get_chunk(cl, msg, chunk_idx, timeout=timeout)
        )
        hedge = None
        try:
            done, _ = await asyncio.wait({primary}, timeout=_hedge_delay())
            if primary in done:
                return primary.result()
            hedge = asyncio.create_task(
                _hedge_fetch(
                    chat_id,
                    message_id,
                    dc_id,
                    chunk_idx,
                    getattr(cl, "pool_index", None),
                    timeout,
                )
            )
            done, _ = await asyncio.wait(
                {primary, hedge}, return_when=asyncio.FIRST_COMPLETED
            )
            if hedge in done:
                try:
                    hdata = hedge.result()
                except Exception:
                    hdata = None
                if hdata:
                    _hedge_stats["wins"] += 1
                    return hdata
            # Hedge produced nothing first — the primary is the real answer.
            return await primary
        finally:
            if not primary.done():
                primary.cancel()
            if hedge is not None and not hedge.done():
                hedge.cancel()

    async def _fetch_batch(
        batch_start, batch_end, cl, msg, sem, timeout=None, stall=None
    ):
        """Fetch a batch, assigning each chunk as it arrives.
        Forward-caches each chunk immediately so concurrent streams
        of the same file benefit before the yield loop.
        Acquires a backpressure permit per chunk to cap in-flight
        resolved-but-unyielded data — prevents OOM for huge files.

        Uses a stall-based timeout: aborts only when *no chunk* has arrived
        for ``stall`` seconds, so a batch that is making slow-but-steady
        progress (Telegram throttling) isn't aborted and re-fetched.
        """
        if timeout is None:
            timeout = STREAM_BATCH_TIMEOUT_S
        if stall is None:
            stall = STREAM_BATCH_STALL_S
        t0 = time.perf_counter()
        last_progress = t0
        current = batch_start
        # Order matters: DC-cooldown wait (unbounded-ish) → transmission slot
        # (bounded 10s) → global session lock. Waiting on the semaphore while
        # inside _media_session_scope held the process-wide lock for up to
        # STREAM_SEM_WAIT_TIMEOUT_S, stalling every OTHER bot's cold-session
        # establishment behind an unrelated, saturated bot.
        dc_id = _msg_dc_id(msg)
        if dc_id is not None and not _session_ready(cl, dc_id):
            await _wait_dc_cooldown(dc_id)
        # Acquire the transmission slot with a short, separate timeout so
        # queueing behind a busy bot never eats the fetch budget.
        try:
            await asyncio.wait_for(sem.acquire(), timeout=STREAM_SEM_WAIT_TIMEOUT_S)
        except asyncio.TimeoutError:
            logger.warning(
                "Batch %d-%d waited %.0fs for bot %d — skipping",
                batch_start,
                batch_end,
                STREAM_SEM_WAIT_TIMEOUT_S,
                getattr(cl, "pool_index", "?"),
            )
            return False
        try:
            async with _media_session_scope(cl, msg):
                # One bounded GetFile per chunk. The batch still has a total
                # budget, but each individual request gets a short cap so a
                # single dead request fails fast and the worker can retry the
                # chunk on another bot instead of holding the whole batch.
                # The budget starts AFTER cold session establishment: a
                # first-time cross-DC auth can legitimately take >10 s and
                # must not make the batch look like an immediate timeout.
                deadline = time.perf_counter() + timeout
                # First-chunk deadline (head-of-line protection). A wedged bot
                # can accept a batch and return nothing for the full 40 s
                # budget while every later chunk waits behind it. Abort fast
                # when a worker has produced ZERO chunks, so the batch is
                # reassigned instead of stalling playback.
                first_deadline = time.perf_counter() + min(
                    timeout, STREAM_BATCH_FIRST_CHUNK_S
                )
                for chunk_idx in range(batch_start, batch_end + 1):
                    remaining = deadline - time.perf_counter()
                    if remaining <= 0:
                        raise asyncio.TimeoutError
                    if (
                        current == batch_start
                        and time.perf_counter() > first_deadline
                    ):
                        logger.warning(
                            "Batch %d-%d first chunk not ready after %.0fs "
                            "(bot %d) — reassigning",
                            batch_start,
                            batch_end,
                            STREAM_BATCH_FIRST_CHUNK_S,
                            getattr(cl, "pool_index", "?"),
                        )
                        raise asyncio.TimeoutError
                    part = await _get_chunk_hedged(
                        chunk_idx,
                        cl,
                        msg,
                        dc_id,
                        min(remaining, STREAM_MEDIA_REQUEST_TIMEOUT_S),
                    )
                    if not part:
                        logger.warning(
                            "Batch %d-%d empty chunk %d (bot %d, got %d/%d)",
                            batch_start,
                            batch_end,
                            chunk_idx,
                            getattr(cl, "pool_index", "?"),
                            current - batch_start,
                            batch_end - batch_start + 1,
                        )
                        return False
                    now = time.perf_counter()
                    if current > batch_start and now - last_progress > stall:
                        logger.warning(
                            "Batch %d-%d stalled %.0fs (bot %d, got %d/%d)",
                            batch_start,
                            batch_end,
                            now - last_progress,
                            getattr(cl, "pool_index", "?"),
                            current - batch_start,
                            batch_end - batch_start + 1,
                        )
                        break
                    data = part
                    # A download is a forward-only sweep: the backward RAM
                    # cache would hold every 1 MB chunk for 30 min with no
                    # reuse, so keep downloads in the disk tier only.
                    if not disable_prefetch:
                        video_cache.put(current, data)
                    _schedule_disk_write(chat_id, message_id, current, data)
                    await _resolve_chunk_now(current, data)
                    current += 1
                    last_progress = time.perf_counter()
                    # Last chunk of the file can be short; there is nothing
                    # after it, so stop instead of asking for a zero-byte next.
                    if len(data) < CHUNK_SIZE:
                        break
        except asyncio.TimeoutError:
            logger.warning(
                "Batch %d-%d timed out after %.1fs (budget %.0fs, bot %d, got %d/%d)",
                batch_start,
                batch_end,
                time.perf_counter() - t0,
                timeout,
                getattr(cl, "pool_index", "?"),
                current - batch_start,
                batch_end - batch_start + 1,
            )
            return False
        finally:
            sem.release()
        elapsed = time.perf_counter() - t0
        if elapsed > 2.5:
            logger.warning(
                "Slow batch %d-%d: %.1fs (bot %d)",
                batch_start,
                batch_end,
                elapsed,
                getattr(cl, "pool_index", "?"),
            )
        return current - 1 == batch_end

    async def _fetch_one(chunk_offset, cl, msg, sem, timeout=None, dedupe=True):
        """Fetch a single chunk, forward-caching it on success. Stops after timeout."""
        if timeout is None:
            timeout = STREAM_CHUNK_TIMEOUT_S
        # Same ordering as _fetch_batch: cooldown → transmission slot → session
        # lock, so a busy bot's semaphore never stalls the global lock.
        dc_id = _msg_dc_id(msg)
        if dc_id is not None and not _session_ready(cl, dc_id):
            await _wait_dc_cooldown(dc_id)
        try:
            await asyncio.wait_for(sem.acquire(), timeout=STREAM_SEM_WAIT_TIMEOUT_S)
        except asyncio.TimeoutError:
            return None
        try:
            async with _media_session_scope(cl, msg):
                # One bounded GetFile per chunk (see _raw_get_chunk). The cap
                # keeps a stuck media session from holding this chunk forever;
                # callers rotate to another bot when it returns None.
                data = await _raw_get_chunk(
                    cl, msg, chunk_offset, timeout=timeout, dedupe=dedupe
                )
                if not data:
                    return None
                if not disable_prefetch:
                    video_cache.put(chunk_offset, data)
                _schedule_disk_write(chat_id, message_id, chunk_offset, data)
                return data
        except asyncio.TimeoutError:
            logger.warning("Chunk %d timed out after %.0fs", chunk_offset, timeout)
            return None
        except (
            FileReferenceInvalid,
            FileReferenceExpired,
            AuthKeyUnregistered,
            AuthBytesInvalid,
        ):
            raise
        except Exception:
            return None
        finally:
            sem.release()

    async def _refetch_chunk(chunk_offset, cl, msg, sem, *, c_idx=None, invalidate=False):
        """Retry one chunk after a typed media error, returning ``(data, msg)``.

        ``data is None`` means the retry failed and ``msg`` is whatever message
        reference is still usable. The retry deliberately goes through
        ``_fetch_one``: it applies the wall-clock timeout, the media-session
        scope, the transmission-slot timeout and the RAM+disk write. The three
        hand-rolled copies this replaces used a bare ``async with sem`` +
        ``stream_media`` — a wedged media session could pin the worker and its
        client permit forever, and the recovered chunk never reached the disk
        cache (so a reconnect lost it again).
        """
        who = c_idx if c_idx is not None else getattr(cl, "pool_index", "?")
        try:
            if c_idx is not None:
                async with get_client_reconnect_lock(c_idx):
                    if invalidate:
                        await _invalidate_media_sessions(cl, _msg_dc_id(msg))
                    if not await reconnect_client(cl):
                        logger.error(
                            "Bot %d: reconnect failed for chunk %d", who, chunk_offset
                        )
                        return None, msg
                    msg = await _fetch_message(cl, chat_id, message_id, force=True)
                    return await _fetch_one(
                        chunk_offset, cl, msg, sem, dedupe=False
                    ), msg
            msg = await _fetch_message(cl, chat_id, message_id, force=True)
            return await _fetch_one(chunk_offset, cl, msg, sem, dedupe=False), msg
        except Exception as e:
            logger.error(
                "Bot %s failed chunk %d after retry: %s", who, chunk_offset, e
            )
            return None, msg

    async def worker(worker_id: int):
        pool = get_client_pool()
        dc_id = _msg_dc_id(initial_message)
        try:
            async with pool.use_client(preferred_dc=dc_id) as (client, c_idx):
                # Fully-cached range? Nothing to fetch — don't even do a
                # get_messages RPC (they flood-wait under load).
                if task_queue.empty():
                    return
                # Each worker normally fetches its own fresh Message so file references
                # are per-client and valid. Bot 0 gets the already-fetched initial_message
                # to save ~1s round-trip on first chunk.
                if c_idx == 0:
                    local_msg = initial_message
                else:
                    try:
                        local_msg = await _fetch_message(client, chat_id, message_id)
                    except Exception as e:
                        logger.error(
                            "Bot %d: failed to fetch message %d: %s",
                            c_idx,
                            message_id,
                            e,
                        )
                        return
                if not local_msg:
                    logger.error(
                        "Bot %d: message %d not found — failing chunks",
                        c_idx,
                        message_id,
                    )
                    while not task_queue.empty():
                        try:
                            batch_start, batch_end = task_queue.get_nowait()
                        except asyncio.QueueEmpty:
                            break
                        for chunk_offset in range(batch_start, batch_end + 1):
                            fut = results[chunk_offset]
                            if not fut.done():
                                fut.set_exception(
                                    SourceMessageGone(
                                        f"message {message_id} not found in chat {chat_id}"
                                    )
                                )
                                # Mark retrieved so an early client disconnect
                                # (futures never awaited) doesn't warn at GC.
                                fut.exception()
                        task_queue.task_done()
                    return

                # Get semaphore for this client to ensure we don't exceed max_concurrent_transmissions
                # This prevents the "Request refused" or internal queue buildup in Pyrogram
                semaphore = get_client_semaphore(c_idx)
                worker_failed = False

                while not task_queue.empty():
                    try:
                        batch_start, batch_end = task_queue.get_nowait()
                    except asyncio.QueueEmpty:
                        break

                    batch_ok = False
                    try:
                        # Kurigram's stream_media handles CDN redirects internally
                        # (FileCdnRedirect → temp CDN session → decrypt → hash check),
                        # so a single native path covers both normal and CDN fetches.
                        batch_ok = await _fetch_batch(
                            batch_start, batch_end, client, local_msg, semaphore
                        )
                    except (FileReferenceInvalid, FileReferenceExpired):
                        logger.warning(
                            "Bot %d: batch file reference expired, re-fetching message",
                            c_idx,
                        )
                        _mark_msg_poisoned(client, chat_id, message_id)
                        try:
                            local_msg = await _fetch_message(
                                client, chat_id, message_id, force=True
                            )
                            batch_ok = await _fetch_batch(
                                batch_start, batch_end, client, local_msg, semaphore
                            )
                        except Exception:
                            pass
                    except AuthKeyUnregistered:
                        logger.warning(
                            "Bot %d: auth key expired in batch, reconnecting...", c_idx
                        )
                        async with get_client_reconnect_lock(c_idx):
                            if await reconnect_client(client):
                                try:
                                    local_msg = await _fetch_message(
                                        client, chat_id, message_id, force=True
                                    )
                                    batch_ok = await _fetch_batch(
                                        batch_start,
                                        batch_end,
                                        client,
                                        local_msg,
                                        semaphore,
                                    )
                                except Exception:
                                    pass
                    except AuthBytesInvalid:
                        logger.warning(
                            "Bot %d: auth bytes invalid, refreshing media session...",
                            c_idx,
                        )
                        async with get_client_reconnect_lock(c_idx):
                            await _invalidate_media_sessions(
                                client, _msg_dc_id(local_msg)
                            )
                            if await reconnect_client(client):
                                try:
                                    local_msg = await _fetch_message(
                                        client, chat_id, message_id, force=True
                                    )
                                    batch_ok = await _fetch_batch(
                                        batch_start,
                                        batch_end,
                                        client,
                                        local_msg,
                                        semaphore,
                                    )
                                except Exception:
                                    pass
                    except Exception as e:
                        logger.error(
                            "Bot %d failed batch %d-%d: %s",
                            c_idx,
                            batch_start,
                            batch_end,
                            e,
                        )
                        worker_failed = True

                    if batch_ok:
                        pool.mark_dc_warm(c_idx, dc_id)
                        task_queue.task_done()
                        continue

                    # Fallback: fetch each missing chunk individually. Try a
                    # DIFFERENT bot first — a failed/zero-progress batch usually
                    # means this bot's session is wedged, and re-trying here
                    # just burns another per-chunk timeout per chunk.
                    for chunk_offset in range(batch_start, batch_end + 1):
                        if chunk_offset not in results or results[chunk_offset].done():
                            continue
                        alt = await _fetch_chunk_now(chunk_offset, exclude=c_idx)
                        if alt is not None:
                            await _resolve_chunk_now(chunk_offset, alt)
                            continue
                        try:
                            chunk_data = await _fetch_one(
                                chunk_offset, client, local_msg, semaphore
                            )
                            if chunk_data is not None:
                                await _resolve_chunk_now(chunk_offset, chunk_data)
                                continue
                            # Timed out on this bot as well. Pause briefly if the
                            # file keeps returning empties (NoBuf refill breaker)
                            # so we don't stampede Telegram while a session is
                            # degraded.
                            pool.report_failure(c_idx)
                            await _refill_backoff(chat_id, message_id)
                        except (FileReferenceInvalid, FileReferenceExpired):
                            logger.warning(
                                "Bot %d: file reference expired for chunk %d",
                                c_idx,
                                chunk_offset,
                            )
                            _mark_msg_poisoned(client, chat_id, message_id)
                            data, local_msg = await _refetch_chunk(
                                chunk_offset, client, local_msg, semaphore
                            )
                            if data is not None:
                                await _resolve_chunk_now(chunk_offset, data)
                                continue
                            logger.error(
                                "Bot %d failed chunk %d after re-fetch",
                                c_idx,
                                chunk_offset,
                            )
                        except AuthKeyUnregistered:
                            logger.warning(
                                "Bot %d: auth key expired for chunk %d",
                                c_idx,
                                chunk_offset,
                            )
                            data, local_msg = await _refetch_chunk(
                                chunk_offset,
                                client,
                                local_msg,
                                semaphore,
                                c_idx=c_idx,
                            )
                            if data is not None:
                                await _resolve_chunk_now(chunk_offset, data)
                                continue
                        except AuthBytesInvalid:
                            logger.warning(
                                "Bot %d: auth bytes invalid for chunk %d, refreshing media session...",
                                c_idx,
                                chunk_offset,
                            )
                            data, local_msg = await _refetch_chunk(
                                chunk_offset,
                                client,
                                local_msg,
                                semaphore,
                                c_idx=c_idx,
                                invalidate=True,
                            )
                            if data is not None:
                                await _resolve_chunk_now(chunk_offset, data)
                                continue
                        except Exception as e:
                            logger.error(
                                "Bot %d failed chunk %d: %s", c_idx, chunk_offset, e
                            )
                            worker_failed = True
                    task_queue.task_done()
                if worker_failed:
                    pool.report_failure(c_idx)
                else:
                    pool.report_success(c_idx)
        except ClientPoolEmpty:
            logger.error("Worker %d: no connected client available", worker_id)
        except asyncio.TimeoutError:
            logger.error("Worker %d: timed out waiting for client", worker_id)

    # Launch workers — but only when there are uncached chunks to fetch. A
    # fully RAM/disk-cached range has an empty queue; spawning workers would
    # just have each grab a client slot to find nothing (needless lock churn
    # on cached seeks). Disk-resident chunks are resolved lazily by
    # _resolve_chunk / _fetch_chunk_now, which take clients on demand.
    worker_tasks = []
    if not task_queue.empty():
        worker_tasks = [asyncio.create_task(worker(i)) for i in range(concurrency)]

    async def _drain_workers():
        # Bounded: a worker wedged in a Telegram RPC (flood wait, broken DC)
        # must never hold the HTTP response open for minutes — abandon it
        # after 5s. Shared by the prebuffer error path and the main finally.
        for w in worker_tasks:
            w.cancel()
        if worker_tasks:
            try:
                await asyncio.wait_for(
                    asyncio.gather(*worker_tasks, return_exceptions=True), timeout=5
                )
            except (asyncio.TimeoutError, asyncio.CancelledError):
                logger.warning(
                    "Worker drain timed out for msg %d (%d tasks)",
                    message_id,
                    len(worker_tasks),
                )

    async def _fetch_chunk_now(chunk_idx: int, exclude: int | None = None):
        """Emergency single-chunk fetch used when a chunk that was disk-resident
        at snapshot time is gone by the time the yield loop reaches it (TTL
        sweep / LRU eviction). No worker was assigned to it, so without this
        fallback `await results[chunk_idx]` would hang forever.

        ``exclude`` skips the bot that just timed out so the retry lands on a
        different bot instead of re-hitting the dead request.
        """
        try:
            async with get_client_pool().use_client(
                preferred_dc=_msg_dc_id(initial_message), exclude=exclude
            ) as (fclient, fc_idx):
                fsem = get_client_semaphore(fc_idx)
                fmsg = await _fetch_message(fclient, chat_id, message_id)
                if not fmsg:
                    return None
                return await _fetch_one(
                    chunk_idx, fclient, fmsg, fsem, dedupe=False
                )
        except ClientPoolEmpty:
            return None
        except Exception as e:
            logger.warning("fetch_now chunk %d failed: %s", chunk_idx, e)
            return None

    # ── Yield smoothing: prebuffer before yielding ─────────────────────
    # Wait for MIN_PREBUFFER chunks before the first yield so workers
    # build a pipeline ahead of the HTTP response stream. This absorbs
    # batch-to-batch jitter (flood waits, slow DC) without client-side
    # rebuffering. Raised from 2 → 10 so the player starts with ~10s of
    # video instead of ~2s; media sessions are pre-warmed at boot so the
    # first-batch TTFB stays low (~1-3s healthy, ~5-7s on a slow DC).
    # Tunable so low-bandwidth boxes can trade a little start-of-play
    # smoothness for a much lower time-to-first-byte. Default stays 10 chunks
    # (~10 s of video) for the original hosts; 3 is a good fit when bot fetches
    # are slow and viewers would rather see the spinner end sooner.
    MIN_PREBUFFER = max(1, int(os.environ.get("STREAM_MIN_PREBUFFER", "10")))
    prebuffer_n = min(MIN_PREBUFFER, total_chunks)

    # Resolve disk-resident prebuffer chunks directly (lazy, no RAM burst).
    # This must cover BOTH branches below: with an empty RAM cache a
    # single-chunk range that is disk-resident has NO worker assigned to it
    # (uncached_ranges is empty), so `await results[start_chunk]` would never
    # resolve and the stream would hang forever.
    #
    # Each chunk is waited on with a BOUNDED timeout: a worker that dies
    # without resolving its future (e.g. ClientPoolEmpty) must not leave the
    # stream hanging before its first byte — the emergency single-chunk fetch
    # recovers it, otherwise the stream aborts loudly instead of stalling.
    async def _prebuffer_chunk(cidx):
        if cidx in disk_resident and not results[cidx].done():
            ddata = await asyncio.to_thread(_disk_cache.get, chat_id, message_id, cidx)
            if ddata is not None:
                results[cidx].set_result(ddata)
                return
        try:
            async with asyncio.timeout(_YIELD_CHUNK_TIMEOUT):
                await results[cidx]
        except asyncio.TimeoutError:
            data = await _fetch_chunk_now(cidx)
            if data is not None:
                if not results[cidx].done():
                    results[cidx].set_result(data)
                return
            logger.error(
                "Prebuffer chunk %d unrecoverable — aborting stream %d",
                cidx,
                message_id,
            )
            raise asyncio.TimeoutError(f"Prebuffer chunk {cidx} unrecoverable")

    # The cleanup finally below only covers the yield loop. A prebuffer
    # failure/cancellation must drain the workers and unregister the forward
    # stream too, or they keep fetching (holding pool clients and semaphores)
    # for a response nobody is reading, and the _forward_streams entry leaks
    # until the 8-hour snapshot prune.
    try:
        if prebuffer_n > 1:
            await asyncio.gather(
                *(_prebuffer_chunk(start_chunk + i) for i in range(prebuffer_n))
            )
            logger.info(
                "Prebuffered %d / %d chunks (%.1f MB)",
                prebuffer_n,
                total_chunks,
                prebuffer_n * chunk_size / 1024 / 1024,
            )
        elif prebuffer_n == 1:
            await _prebuffer_chunk(start_chunk)
    except BaseException:
        await _drain_workers()
        results.clear()
        if _forward_streams.get((chat_id, message_id)) is _forward_stream:
            _forward_streams.pop((chat_id, message_id), None)
            _prefetch_size.pop((chat_id, message_id), None)
        _cache_finished_at[(chat_id, message_id)] = time.monotonic()
        if not _forward_streams:
            _schedule_restart()
        raise

    stream_start = time.perf_counter()
    first_chunk_logged = False
    cache_served = 0
    bytes_yielded = 0
    try:

        async def _resolve_chunk(chunk_idx: int) -> bytes:
            """Resolve a chunk for the yield loop. A transient Telegram
            slowdown (flood wait, slow DC) must not truncate the response, so
            a stalled worker result is retried via bounded emergency
            single-chunk fetches before giving up."""
            if chunk_idx in disk_resident:
                ddata = await asyncio.to_thread(
                    _disk_cache.get, chat_id, message_id, chunk_idx
                )
                if ddata is not None:
                    return ddata
                data = await _fetch_chunk_now(chunk_idx)
                if data is not None:
                    return data
            refetches = 0
            while True:
                try:
                    async with asyncio.timeout(_YIELD_CHUNK_TIMEOUT):
                        return await results[chunk_idx]
                except asyncio.TimeoutError:
                    refetches += 1
                    logger.warning(
                        "Chunk %d stalled %.0fs — emergency refetch (%d/%d)",
                        chunk_idx,
                        _YIELD_CHUNK_TIMEOUT,
                        refetches,
                        _STALL_REFETCH_LIMIT,
                    )
                    data = await _fetch_chunk_now(chunk_idx)
                    if data is not None:
                        return data
                    if refetches >= _STALL_REFETCH_LIMIT:
                        logger.error(
                            "Chunk %d unrecoverable after %d refetches — aborting stream %d",
                            chunk_idx,
                            refetches,
                            message_id,
                        )
                        raise asyncio.TimeoutError(
                            f"Chunk {chunk_idx} unrecoverable after {refetches} refetches"
                        )

        for offset in range(total_chunks):
            chunk_idx = start_chunk + offset

            # Try cache first (backward seek), fall back to fetch result
            # After prebuffer, the first MIN_PREBUFFER chunks are already resolved.
            cached_data = video_cache.get(chunk_idx)
            if cached_data is not None:
                chunk_data = cached_data
                cache_served += 1
            else:
                chunk_data = await _resolve_chunk(chunk_idx)
                video_cache.put(chunk_idx, chunk_data)

            # Report playhead so the ahead-prefetcher follows us.
            try:
                _report_playhead(chat_id, message_id, chunk_idx)
            except Exception:
                pass

            bytes_yielded += len(chunk_data)
            if not first_chunk_logged:
                elapsed = time.perf_counter() - stream_start
                logger.info(
                    "Chunk %d in %.1fs (cached=%s)",
                    chunk_idx,
                    elapsed,
                    cached_data is not None,
                )
                first_chunk_logged = True

            # Active client-liveness probe: uvicorn only pushes http.disconnect
            # when it notices the socket died, and half-closed TCP can go
            # unnoticed for a whole range. Poll between chunks so an abandoned
            # stream stops fetching instead of draining the pool to the end.
            if request is not None:
                try:
                    if await request.is_disconnected():
                        logger.info(
                            "Streamgen msg %d ended: client disconnected (polled)",
                            message_id,
                        )
                        return
                except Exception:
                    pass  # never let a liveness check kill a healthy stream

            yield chunk_data
            # Release the backpressure permit only if this chunk acquired one
            # (cache/emergency-served chunks never did — releasing for them
            # would let workers resolve past the in-flight cap).
            if chunk_idx in _permit_held:
                _permit_held.discard(chunk_idx)
                _backpressure.release()
            del results[chunk_idx]
            # Refresh forward stream timestamp every 100 chunks
            if offset % 100 == 0:
                fwd_key = (chat_id, message_id)
                if fwd_key in _forward_streams:
                    _forward_streams[fwd_key]["updated_at"] = time.monotonic()

        # Range continuation (NoBuf): when a playback range finishes, keep the
        # prefetcher running just past the last chunk so the player's NEXT range
        # is already partially cached instead of a cold Telegram fetch.
        if not disable_prefetch:
            k = (chat_id, message_id)
            if _prefetch_cursor.get(k, 0) <= end_chunk:
                _prefetch_cursor[k] = end_chunk + 1
            if _prefetch_hwm.get(k, -1) < end_chunk:
                _prefetch_hwm[k] = end_chunk
            start_ahead_prefetch(
                chat_id, message_id, _media.file_size if _media else 0
            )
    finally:
        # Diagnose WHY a stream ended short: log the pending exception type so a
        # mid-stream abort is never silent (normally an asyncio.TimeoutError from
        # _resolve_chunk, or a CancelledError from the ASGI/response layer).
        ei = sys.exc_info()
        if ei[0] is not None:
            if ei[0] is GeneratorExit:
                # Client went away mid-stream (seek/stop/close) — routine,
                # not an error. Don't spam the log with tracebacks.
                logger.info("Streamgen msg %d ended: client disconnected", message_id)
            elif ei[0] is asyncio.CancelledError:
                # ASGI layer cancelled us — uvicorn tears down the response
                # task the moment the client socket dies (or on shutdown).
                logger.info(
                    "Streamgen msg %d ended: cancelled (client disconnect/shutdown)",
                    message_id,
                )
            else:
                import traceback as _tb

                logger.error(
                    "Streamgen msg %d aborted: %s: %s\n%s",
                    message_id,
                    ei[0].__name__,
                    ei[1],
                    "".join(_tb.format_tb(ei[2])),
                )
        # Cancel workers, await drain, then clear results (avoids "Task destroyed but pending").
        await _drain_workers()
        results.clear()
        if _forward_streams.get((chat_id, message_id)) is _forward_stream:
            _forward_streams.pop((chat_id, message_id), None)
            # Stream over — drop the prefetch size so the key can be re-seeded
            # by start_ahead_prefetch on the next stream. Prevents unbounded
            # growth of _prefetch_size across distinct movies streamed this boot.
            _prefetch_size.pop((chat_id, message_id), None)
        # Full GC + malloc_trim stall the event loop for tens of ms and this
        # runs at the end of EVERY stream (incl. every range request); the
        # OOM guard already does the same work off-loop every 15s.
        def _gc_and_trim():
            collected = gc.collect()
            if _libc is not None:
                try:
                    _libc.malloc_trim(0)
                except Exception:
                    pass
            return collected

        try:
            gced = await asyncio.to_thread(_gc_and_trim)
        except Exception:
            gced = 0
        if gced > 10000:
            logger.info("Stream cleanup: gc %d objs, malloc_trim", gced)
        # Keep cache alive for CACHE_TTL (30min) — resume after network drop
        _cache_finished_at[(chat_id, message_id)] = time.monotonic()
        # Schedule restart when no streams remain — frees page cache
        if not _forward_streams:
            _schedule_restart()
        # Cache kept alive across seek requests — OOM guard in main.py handles eviction
        elapsed = time.perf_counter() - stream_start
        cinfo = video_cache.info
        logger.info(
            "Done: %d ch, %.1f MB, %.1fs",
            total_chunks,
            bytes_yielded / 1024 / 1024,
            elapsed,
        )
        logger.info("Cache hits/evicts: %d/%d", cinfo["hits"], cinfo["evictions"])


def _admission_key(message) -> str:
    """Admission slot identity: the underlying file, shared across viewers
    and range requests. Matches the router gate key (``msg:<id>``)."""
    mid = getattr(message, "id", None)
    return f"msg:{mid}" if mid is not None else f"msgobj:{id(message)}"


async def stream_file(
    client: Client,  # kept for API compat; pool is used instead
    message,
    from_bytes: int,
    until_bytes: int,
    request=None,
    disable_prefetch: bool = False,
) -> AsyncGenerator[bytes, None]:
    """Stream a file range using the multi-client pool.
    Limits concurrent streams to prevent OOM from prebuffers stacking.
    """
    CHUNK_SIZE = 1024 * 1024

    total_bytes_needed = until_bytes - from_bytes + 1
    bytes_yielded = 0
    bytes_to_skip = from_bytes % CHUNK_SIZE

    t0 = time.perf_counter()
    logger.debug(
        "Streaming %d-%d (%d bytes)", from_bytes, until_bytes, total_bytes_needed
    )

    # Admission gate (backstop for non-router callers like cast/probe; the
    # routers pre-acquire for a clean 503 before headers). The sidecar caps
    # *distinct* cold files; same-file ranges/viewers share the slot. The
    # router token and this one are the same key, so this joins shared.
    # Fail-open when the sidecar is down (client returns a bypass token).
    # Disk-cached first chunk: pure local reads, no Telegram pressure —
    # skip the cold-stream queue entirely (mirrors the router bypass).
    _cached_bypass = False
    try:
        _chat_id = getattr(getattr(message, "chat", None), "id", None)
        _mid = getattr(message, "id", None)
        if _chat_id is not None and _mid is not None:
            _cached_bypass = await asyncio.to_thread(
                _disk_cache.contains, _chat_id, _mid, from_bytes // CHUNK_SIZE
            )
    except Exception:
        _cached_bypass = False
    try:
        if _cached_bypass:
            admission_token = AdmissionToken(None, _admission_key(message))
        else:
            admission_token = await admission_client.acquire(_admission_key(message))
    except (AdmissionTimeout, AdmissionFull) as e:
        logger.warning("stream admission rejected key=%s: %s", _admission_key(message), e)
        raise asyncio.TimeoutError(str(e)) from e
    try:
        await _stream_semaphore.acquire()
        try:
            # Close the inner generator deterministically. ``async for`` does NOT
            # close its iterator on ``break`` (or when this generator is closed
            # mid-range), so without ``aclosing`` the worker tasks, in-flight
            # futures and the _forward_streams registration would survive until
            # the async-generator finalizer eventually ran.
            async with aclosing(
                parallel_stream_generator(
                    message,
                    from_bytes,
                    total_bytes_needed,
                    request=request,
                    disable_prefetch=disable_prefetch,
                )
            ) as chunks:
                async for chunk in chunks:
                    if bytes_to_skip > 0:
                        chunk = chunk[bytes_to_skip:]
                        bytes_to_skip = 0

                    remaining = total_bytes_needed - bytes_yielded
                    if len(chunk) > remaining:
                        chunk = chunk[:remaining]

                    yield chunk
                    bytes_yielded += len(chunk)
                    if bytes_yielded >= total_bytes_needed:
                        break
        finally:
            _stream_semaphore.release()
    finally:
        admission_token.release()

    elapsed = time.perf_counter() - t0
    logger.info(
        "stream_file %d-%d done: %.1f MB in %.1fs (%.1f Mbps)",
        from_bytes,
        until_bytes,
        bytes_yielded / 1024 / 1024,
        elapsed,
        bytes_yielded * 8 / elapsed / 1024 / 1024 if elapsed > 0 else 0,
    )
