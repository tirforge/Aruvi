"""
PyroTGFork MTProto client for Telegram interactions.
Handles both bot commands and file streaming via a client pool.
"""

import time
import os
import traceback
from .patch import Client
from pyrogram.types import Message
from cachebox import TTLCache
from .crypto_backend import log_backend
from .config import get_settings
from .telegram_errors import flood_wait_seconds, is_flood
from pathlib import Path
import asyncio
import logging


settings = get_settings()

BASE_DIR = Path(__file__).resolve().parent.parent
SESSION_DIR = Path(os.environ.get("TELEGRAM_SESSION_DIR", str(BASE_DIR / "session")))


def get_session_name(index: int) -> str:
    return str(SESSION_DIR / f"bot_{index}")


logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setLevel(logging.DEBUG)
    _h.setFormatter(logging.Formatter("telegram %(levelname)s: %(message)s"))
    logger.addHandler(_h)
    logger.propagate = False

# Pyrogram stores one SQLite session file per client under SESSION_DIR and
# calls sqlite3.connect() on that path directly. A fresh clone (or a container
# without a pre-created mount point) has no such directory, and every client
# then fails with sqlite3.OperationalError: unable to open database file —
# sqlite3 will create the *file*, never the parent directory.
try:
    SESSION_DIR.mkdir(parents=True, exist_ok=True)
except OSError as _exc:  # read-only mount / bad TELEGRAM_SESSION_DIR
    logger.warning("Could not create session dir %s: %s", SESSION_DIR, _exc)

# In-memory log collector (capped at 200 to prevent memory growth)
_startup_logs: list[str] = []
_MAX_DIAG_LOGS = 200


def diag_log(msg):
    _startup_logs.append(msg)
    if len(_startup_logs) > _MAX_DIAG_LOGS:
        _startup_logs.pop(0)
    logger.info(msg)


def get_diag_logs():
    return list(_startup_logs)


# Build pool at module level
tokens = settings.all_bot_tokens
# Cap the pool from the environment so a 2-viewer deployment can drop helper
# bots that only add per-IP flood pressure. 0 (default) keeps every token.
_max_clients = int(os.environ.get("TELEGRAM_MAX_CLIENTS", "0") or 0)
if _max_clients > 0 and len(tokens) > _max_clients:
    diag_log(f"Capping clients {len(tokens)} -> {_max_clients} (TELEGRAM_MAX_CLIENTS)")
    tokens = tokens[:_max_clients]
clients = []

_proxy_kwargs = {}
# HF Spaces sets SPACE_ID — Telegram DCs are reachable directly there
_on_hf = bool(os.environ.get("SPACE_ID"))
if _on_hf and settings.mt_proxy_url:
    diag_log("HF Space detected — ignoring MT_PROXY_URL, connecting directly")
elif settings.mt_proxy_url:
    from urllib.parse import urlparse

    p = urlparse(settings.mt_proxy_url)
    proxy_cfg = dict(
        scheme=p.scheme or "socks5",
        hostname=p.hostname or "127.0.0.1",
        port=p.port or 1080,
    )
    if p.username:
        proxy_cfg["username"] = p.username
    if p.password:
        proxy_cfg["password"] = p.password
    _proxy_kwargs["proxy"] = proxy_cfg
    auth = f"{p.username}@{p.hostname}" if p.username else p.hostname
    diag_log(f"Using MT proxy: {auth}:{p.port or 1080}")
else:
    diag_log("No MT proxy set — connecting directly to Telegram DCs")

diag_log(f"Creating {len(tokens)} client(s)...")
for i, token in enumerate(tokens):
    diag_log(f"Client {i}: building at module level...")
    kwargs = dict(
        api_id=settings.telegram_api_id,
        api_hash=settings.telegram_api_hash,
        bot_token=token,
        ipv6=False,
        max_concurrent_transmissions=settings.telegram_client_concurrency,
        # Kurigram sleeps (up to sleep_threshold) instead of raising on
        # FLOOD_WAIT. Media fetches already hardcode 30s; raising the client
        # default lets get_messages / ExportAuthorization absorb short throttles
        # instead of failing batches under load.
        sleep_threshold=15,
        no_updates=(i > 0),
        **_proxy_kwargs,
    )
    client = Client(name=get_session_name(i), **kwargs)
    diag_log(f"Client {i}: built (is_connected={client.is_connected})")
    client.pool_index = i
    clients.append(client)

tg_client = clients[0]
# A pyaes fallback caps one core at ~3 Mbit/s, so it must not pass silently.
log_backend(logger, diag_log)
diag_log("Module-level setup complete")


# ── lifecycle helpers ────────────────────────────────────────────────

# Serialize start() per client: both the lifespan start_all_clients() and
# _finish_startup() fire helpers, and two concurrent starts on one client hit
# connect()'s "already connected" guard, stranding the loser.
_start_locks: dict[int, asyncio.Lock] = {}


def get_start_lock(i: int) -> asyncio.Lock:
    if i not in _start_locks:
        _start_locks[i] = asyncio.Lock()
    return _start_locks[i]


# Fire-and-forget tasks are tracked so shutdown can cancel them instead of
# leaving orphaned coroutines (retries, warmups) running mid-teardown.
_bg_tasks: set[asyncio.Task] = set()


def _spawn(coro) -> asyncio.Task:
    t = asyncio.create_task(coro)
    _bg_tasks.add(t)
    t.add_done_callback(_bg_tasks.discard)
    return t


async def start_one_client(i, c):
    max_attempts = 3
    # Full logins (ImportBotAuthorization on a fresh session) + crypto cold
    # start can exceed the old 20s on a slow DC; 45s absorbs that without
    # letting a hung auth hold the boot too long.
    connect_timeout = 45
    async with get_start_lock(i):
        for attempt in range(1, max_attempts + 1):
            if c.is_connected:
                diag_log(f"Client {i}: already connected — skipping start")
                return
            try:
                diag_log(
                    f"Client {i}: starting (attempt {attempt}, is_connected={c.is_connected})"
                )
                await asyncio.wait_for(c.start(), timeout=connect_timeout)
                diag_log(
                    f"Client {i}: start() returned (is_connected={c.is_connected})"
                )
                me = await asyncio.wait_for(c.get_me(), timeout=15)
                label = "Main" if i == 0 else "Helper"
                diag_log(f"Client {i} ({label}) started → @{me.username}")
                return
            except Exception as e:
                # A concurrent start() that won the race raises a plain builtin
                # ConnectionError("Client is already connected") — pyrogram has
                # no typed subclass for it, and matching the message text broke
                # whenever upstream reworded it. The client's own state is the
                # reliable signal: connected means the start already happened.
                if c.is_connected:
                    diag_log(
                        f"Client {i}: already connected (caught) — treating as started"
                    )
                    return
                # Flood wait: sleep for the value Telegram sent, then retry.
                # Reading str(e) with a bare \d+ picked up the status code
                # ("[420 FLOOD_WAIT_X] - wait 42 seconds" -> 420), so every
                # wait was clamped to the 120s cap instead of the real value.
                if is_flood(e):
                    wait = min(flood_wait_seconds(e) or 60, 120)
                    diag_log(f"Client {i}: flood wait {wait}s, retrying...")
                    await asyncio.sleep(wait)
                    continue
                # A failed connect must be retried here, never re-raised:
                # start_all_clients() gathers these tasks, so one escaping
                # ConnectionError aborted the entire startup instead of
                # leaving just this client down.
                if attempt < max_attempts:
                    delay = 2**attempt
                    diag_log(
                        f"Client {i}: transient error (attempt {attempt}): {e}. Retrying in {delay}s..."
                    )
                    await asyncio.sleep(delay)
                    continue
                tb = traceback.format_exc()
                diag_log(
                    f"Client {i} failed to start after {max_attempts} attempts: {e}\n{tb}"
                )
    # If all attempts exhausted and this is main bot, log and continue
    # (server starts without it; background retries in _finish_startup)
    if i == 0 and not c.is_connected:
        diag_log(
            f"Bot 0 failed to connect after {max_attempts} attempts — starting server anyway"
        )


async def start_all_clients():
    logger.info("Starting %d Telegram client(s)...", len(clients))
    tasks = [start_one_client(i, c) for i, c in enumerate(clients)]
    await asyncio.gather(*tasks)


async def stop_one_client(c):
    try:
        if c.is_connected:
            await c.stop()
    except Exception:
        pass


async def stop_all_clients():
    for c in clients:
        await stop_one_client(c)


# Reconnect circuit breaker: per-client cooldown after a failed re-auth so
# concurrent workers/streams back off instead of hammering Telegram's auth.
_reconnect_cooldown_until: dict[int, float] = {}
_RECONNECT_COOLDOWN = 60.0


async def reconnect_client(client: Client) -> bool:
    """Disconnect, re-authorize, and reconnect a Pyrogram client.

    Uses start() (not just connect()) so a new auth key is obtained
    when the old one was invalidated (AuthKeyUnregistered).
    Returns True if reconnection succeeded, False otherwise.
    """
    idx = getattr(client, "pool_index", 0)
    now = time.monotonic()
    if _reconnect_cooldown_until.get(idx, 0) > now:
        diag_log(f"Client {idx}: reconnect on cooldown, skipping")
        return False
    try:
        # Serialize with start_one_client/_retry_bot_0 on the same client —
        # two concurrent starts strand the loser in connect()'s
        # "already connected" guard.
        async with get_start_lock(idx):
            # Re-check inside the lock: a caller that waited here while
            # another thread's reconnect failed must honour the cooldown it
            # just set instead of immediately re-hammering Telegram auth.
            if _reconnect_cooldown_until.get(idx, 0) > time.monotonic():
                return False
            if client.is_connected:
                # Bound disconnect/start like start_one_client(): an unbounded
                # hang here holds the per-client start lock forever, wedging
                # every later reconnect/start retry queued behind it. The
                # wait_for expiry lands in the cooldown branch below.
                await asyncio.wait_for(client.disconnect(), timeout=15)
            await asyncio.wait_for(client.start(), timeout=45)
        diag_log(
            f"Client {getattr(client, 'pool_index', '?')} re-authorized successfully"
        )
        return True
    except Exception as e:
        # Circuit breaker: failed reconnects are often Telegram-side auth
        # rate-limiting — retrying immediately across many workers just hammers
        # it. Back off before the next attempt.
        _reconnect_cooldown_until[idx] = time.monotonic() + _RECONNECT_COOLDOWN
        diag_log(
            f"Client {getattr(client, 'pool_index', '?')} re-auth failed: {e} (cooldown {_RECONNECT_COOLDOWN:.0f}s)"
        )
        return False


async def start_telegram_client():
    """Called from app lifespan — starts main bot and warms DC before returning.

    The server will NOT yield until the main bot is connected and has
    established a connection to the storage channel DC. This eliminates
    the 5-7s Telegram DC auth init on the first user request (cold start).
    Helper bots continue starting in background.
    Returns the background task so the caller can cancel it on shutdown.
    """
    # Await main bot connection so DC is warm for streaming
    await start_one_client(0, clients[0])

    # Force DC connection by fetching one message from storage channel
    channel_id = settings.telegram_storage_channel_id
    if channel_id and clients[0].is_connected:
        try:
            msg = await asyncio.wait_for(
                clients[0].get_messages(channel_id, 1), timeout=15
            )
            if msg:
                diag_log(f"Main bot DC warmed — message {msg.id} fetched from channel")
            else:
                diag_log("Main bot DC warmup: channel returned empty")
        except Exception as e:
            diag_log(f"Main bot DC warmup failed: {e}")
    else:
        diag_log("Main bot DC warmup skipped (no channel or not connected)")

    # Fire helpers in background (non-blocking)
    task = _spawn(_finish_startup())
    return task


async def _warmup_messages():
    """Pre-fetch recent messages on the MAIN bot to fill the message cache.

    Only bot 0's results were ever cached (get_message_from_channel reads
    tg_client's pool_index only), so fetching the same set on every helper
    was pure boot RPC traffic plus flood-wait risk. Helper *media* sessions
    are warmed separately by _warm_media_sessions/_kick_dc_warm.
    """
    channel_id = settings.telegram_storage_channel_id
    if not channel_id:
        return
    primary = next(
        (c for c in clients if getattr(c, "pool_index", 0) == 0 and c.is_connected),
        next((c for c in clients if c.is_connected), None),
    )
    if primary is None:
        return
    try:
        mids = list(range(1, 21))
        # One batched RPC instead of 20 sequential get_messages calls —
        # Pyrogram accepts an id list and returns them in order
        # (non-existent ids come back as empty Message objects).
        msgs = await primary.get_messages(channel_id, mids)
        count = 0
        for msg in msgs or []:
            if msg and not getattr(msg, "empty", False):
                key = (getattr(primary, "pool_index", 0), msg.id)
                if _msg_cache.get(key) is None:
                    _msg_cache.insert(key, msg)
                    count += 1
        diag_log(f"Warmup done — main bot, {len(_msg_cache)} cached ({count} new)")
    except Exception:
        pass  # Warmup is best-effort


async def _finish_startup():
    """Start helper bots in background, wait for ≥13 to connect, then warm up."""
    # Defined for the log line below even when no helpers are configured: with a
    # single bot the len(clients) > 1 branch never ran, so referencing it there
    # raised UnboundLocalError and killed this task — silently skipping channel
    # checks, the bot-0 retry and BOTH warm-ups on single-bot deployments.
    connected = 0
    if len(clients) > 1:
        # Fire all helpers as background tasks (never block on all)
        for i, c in enumerate(clients[1:], 1):
            _spawn(start_one_client(i, c))

        # Poll until enough helpers are connected (or 30s timeout), then move
        # on: remaining helpers finish starting in background and spread via
        # _kick_dc_warm. Waiting for EVERY helper burned the full 30s whenever
        # one bot hit a slow/locked session start, delaying channel checks and
        # media-session warm-up behind a single straggler.
        total_helpers = len(clients) - 1
        MIN_HELPERS = max(
            1,
            min(
                total_helpers,
                int(os.environ.get("TELEGRAM_MIN_HELPERS_AT_BOOT", "5")),
            ),
        )
        for _ in range(60):
            connected = sum(
                1
                for c in clients
                if getattr(c, "pool_index", 0) != 0 and c.is_connected
            )
            if connected >= MIN_HELPERS:
                break
            await asyncio.sleep(0.5)
        diag_log(f"Helper check: {connected}/{len(clients) - 1} connected")

    # Verify each bot can access the storage channel (in parallel — these are
    # independent 2-RPC checks; serially they added ~1-2s per bot to boot).
    channel_id = settings.telegram_storage_channel_id
    if channel_id:
        _check_sem = asyncio.Semaphore(4)

        async def _check_client(i, c):
            async with _check_sem:
                if not c.is_connected:
                    diag_log(f"Client {i}: skipped channel check (not connected)")
                    return
                me = None
                try:
                    me = await c.get_me()
                    msg = await c.get_messages(channel_id, 1)
                    if msg:
                        diag_log(f"Client {i} (@{me.username}): channel access OK")
                    else:
                        diag_log(
                            f"Client {i} (@{me.username}): channel returned empty — add bot as admin"
                        )
                except Exception as e:
                    label = f"@{me.username}" if me is not None else "?"
                    diag_log(
                        f"Client {i} ({label}): CHANNEL_INVALID — add this bot as admin to channel {channel_id}"
                    )
                    diag_log(
                        f"  Bot token starts with: {getattr(c, 'bot_token', '?')[:8]}..."
                    )
                    diag_log(f"  Error: {e}")
                    # A helper without channel access fails every fetch with
                    # CHANNEL_INVALID, wasting rotation slots and spamming
                    # errors. Pull it from the pool until the operator adds
                    # it to the channel and restarts (main bot stays up).
                    if i > 0:
                        c._no_channel = True
                        try:
                            await c.stop()
                        except Exception:
                            pass
                        diag_log(
                            f"Client {i} ({label}): removed from pool until added as channel admin — restart after fixing"
                        )

        await asyncio.gather(*(_check_client(i, c) for i, c in enumerate(clients)))

    # Retry bot 0 if it failed earlier (transient Telegram DC issue)
    if not clients[0].is_connected:
        _spawn(_retry_bot_0())

    # Warm up: pre-fetch recent messages so first user request is fast
    _spawn(_warmup_messages())

    # Warm media sessions SERIALLY. Telegram rate-limits the auth.ExportAuthorization /
    # auth.ImportAuthorization RPC that establishes a media session. If N concurrent
    # cold streams each establish their own session at once, they flood Telegram and
    # every stream stalls (~0 progress). Warming one bot at a time at boot absorbs
    # that one-time throttle risk before any user traffic, so streams reuse the
    # warmed sessions (Pyrogram caches them in client.media_sessions[dc_id]).
    _spawn(_warm_media_sessions())


_WARM_PROBE_N = 40  # recent channel messages probed to discover DCs
_WARM_BOTS_PER_DC = 3  # bots warmed per secondary DC (primary DC: capped below)
# Bots warmed for the primary DC at boot. This should be >= STREAM_START_PARALLEL:
# cold bots are score-penalised, so the first 8 MiB can only fan out across the
# bots whose media session is already warm.
_WARM_PRIMARY_BOTS = max(
    1, min(10, int(os.environ.get("TELEGRAM_WARM_PRIMARY_BOTS", "4")))
)
_WARM_STREAM_TIMEOUT = 10  # per (bot, DC) first-chunk timeout (auth included)
_WARM_TOTAL_TIMEOUT = 60  # primary-DC warm-up deadline; viewers wait only 5 s


async def _warm_media_sessions():
    """Serially establish a media session on EVERY storage-channel DC.

    Channel media is spread across several Telegram DCs (observed 4 here). The
    old warm-up only warmed the DC of one arbitrary message, so files on the
    other DCs always cold-started with a flood-risky auth.ImportAuthorization —
    and stalled when that DC was flaky. We take the DCs from the recent DB files
    (falling back to channel probes), then warm each DC on a few bots one auth at
    a time, so concurrent cold streams reuse the sessions instead of racing a
    flood-waited auth.ExportAuthorization. Best-effort: a (bot, DC) that fails
    is skipped (the runtime _media_session_scope lock still serializes any cold
    session it needs on demand), and a flaky DC is bounded by per-op + total
    timeouts so boot is never held longer than _WARM_TOTAL_TIMEOUT.
    """
    # Imported BEFORE the try: the finally block below always runs, and when
    # these names lived inside the try a failed streaming import raised
    # NameError in the finally instead of reporting the real import error.
    from .streaming import (
        _media_session_lock,
        _media_sessions_warmed,
        _forward_streams,
    )
    from pyrogram.file_id import FileId

    try:
        channel_id = settings.telegram_storage_channel_id
        if not channel_id:
            return
        connected = [c for c in clients if getattr(c, "is_connected", False)]
        if not connected:
            return

        # Discover the channel's DCs. DB is authoritative: recent files encode
        # every DC that holds media, so we warm exactly those. Fall back to
        # channel probes if the DB is unavailable at boot.
        dc_mids = {}  # dc_id -> one representative channel_message_id

        def _add_dc(mid, file_id):
            try:
                dc = FileId.decode(file_id).dc_id
            except Exception:
                return
            if dc not in dc_mids:
                dc_mids[dc] = mid

        async def _load_dcs_from_db() -> bool:
            """Load representative DCs from the files table. True if >=2 found."""
            try:
                from sqlalchemy import text
                from .database import async_session

                async with async_session() as session:
                    rows = await session.execute(
                        text(
                            "SELECT channel_message_id, file_id FROM files "
                            "ORDER BY id DESC LIMIT 80"
                        )
                    )
                    for r in rows:
                        if len(dc_mids) >= 4:
                            break
                        _add_dc(r[0], r[1])
            except Exception:
                return False  # DB unavailable at boot — fall back below
            return len(dc_mids) >= 2

        # Neon can still be waking on a hard restart; retry once before paying
        # for the slower channel-probe fallback.
        if not await _load_dcs_from_db():
            await asyncio.sleep(1.5)
            await _load_dcs_from_db()

        # Fallback: decode DCs from messages already cached / probed.
        if len(dc_mids) < 2:

            async def _add_candidates(cands):
                for m in cands:
                    if not m:
                        continue
                    media = (
                        getattr(m, "video", None)
                        or getattr(m, "document", None)
                        or getattr(m, "audio", None)
                    )
                    if media:
                        _add_dc(m.id, media.file_id)

            await _add_candidates([msg for msg in list(_msg_cache.values())[:200]])
            try:
                last = await asyncio.wait_for(
                    clients[0].get_messages(channel_id, 0), timeout=15
                )
                if last:
                    lo = max(1, last.id - _WARM_PROBE_N + 1)
                    recent = await asyncio.wait_for(
                        clients[0].get_messages(
                            channel_id, list(range(lo, last.id + 1))
                        ),
                        timeout=30,
                    )
                    await _add_candidates(reversed(recent or []))
            except Exception:
                pass
            for cand in range(1, 41):
                try:
                    probe = await asyncio.wait_for(
                        clients[0].get_messages(channel_id, cand), timeout=15
                    )
                    if probe:
                        await _add_candidates([probe])
                except Exception:
                    pass
                if len(dc_mids) >= 4:
                    break
        if not dc_mids:
            diag_log("Media-session warm-up: no media message found, skipping")
            return

        dc_order = list(dc_mids)  # order reflects DB recency (primary DC first)
        jobs = []
        # Boot warms the PRIMARY DC on several bots, plus a few bots on each
        # secondary DC (up to 3), all in this background task. Warming every
        # bot on every DC is what made boot take 45-120 s and starved the
        # first viewer, but warming ONLY the primary left files on secondary
        # DCs paying serialized cold auth (10-25 s, seen as 14-16 s first
        # batches) on their very first play — notably new uploads/grabs,
        # whose DC is whichever Telegram assigned. Three warm bots per
        # secondary DC (spreading via _kick_dc_warm on first use) removes
        # most of that without holding the boot window: live fetches wait at
        # most _WARMUP_WAIT=5 s for this task, then proceed under the lock.
        primary = dc_order[0]
        mid = dc_mids[primary]
        for bot in connected[: min(_WARM_PRIMARY_BOTS, len(connected))]:
            jobs.append((primary, mid, bot))
        secondary_dcs = dc_order[1:4]
        secondary_jobs = []
        for sec_dc in secondary_dcs:
            for bot in connected[:3]:
                secondary_jobs.append((sec_dc, dc_mids[sec_dc], bot))
        diag_log(
            f"Warming media sessions for primary DC {primary} "
            f"(+secondary DCs {secondary_dcs}) "
            f"({len(connected)} bots, {len(jobs)}+{len(secondary_jobs)} jobs)..."
        )
        warmed = 0
        # Run the per-(dc, bot) probes concurrently instead of serializing 14
        # cold ~1 s round-trips. The global _media_session_lock still serializes
        # the actual auth.ImportAuthorization, and a small semaphore caps how
        # many get_messages RPCs hit Telegram at once.
        _warm_parallel = max(
            1, min(8, int(os.environ.get("TELEGRAM_WARM_PARALLEL", "4")))
        )
        warm_sem = asyncio.Semaphore(_warm_parallel)

        async def _warm_one(dc, mid, bot):
            nonlocal warmed
            async with warm_sem:
                # A viewer outranks boot warm-up: if a stream is already active,
                # skip this job entirely rather than hold the media-session lock
                # it may need. Remaining jobs pick up on the next boot.
                if _forward_streams:
                    return
                try:
                    fm = await asyncio.wait_for(
                        bot.get_messages(channel_id, mid), timeout=6
                    )
                    if not fm or not (fm.video or fm.document or fm.audio):
                        return
                    async with (
                        _media_session_lock
                    ):  # never race a user stream's cold auth
                        # Probe with ONE bounded GetFile (same path live streams
                        # use). The old stream_media() probe opened up to eight
                        # parallel requests per job, which is what made the boot
                        # warm-up take the full 120 s deadline while it held the
                        # media-session lock the whole time — and any viewer who
                        # opened a film in that window got 0-byte batches until
                        # warm-up finished.
                        from .streaming import _raw_get_chunk

                        part = await _raw_get_chunk(
                            bot, fm, 0, timeout=_WARM_STREAM_TIMEOUT
                        )
                        if not part:
                            raise RuntimeError("empty warm-up chunk")
                    warmed += 1
                    try:
                        from .streaming import get_client_pool

                        get_client_pool().mark_dc_warm(getattr(bot, "pool_index", 0), dc)
                    except Exception:
                        pass
                    diag_log(
                        f"  Media-session warm-up: dc {dc}, bot {getattr(bot, 'pool_index', '?')} warm"
                    )
                except Exception as e:
                    diag_log(
                        f"  Media-session warm-up: dc {dc}, bot skip ({e})"
                    )

        try:
            async with asyncio.timeout(_WARM_TOTAL_TIMEOUT):
                await asyncio.gather(*(_warm_one(dc, mid, bot) for dc, mid, bot in jobs))
        except asyncio.TimeoutError:
            diag_log(
                f"Media-session warm-up: hit {_WARM_TOTAL_TIMEOUT}s deadline, releasing"
            )
        # Secondary DCs get their OWN deadline in a second phase: serialized
        # behind the session lock, the primary jobs alone can eat the first
        # budget, and a single shared deadline silently dropped every
        # secondary job (live-verified: 8/11 warmed, DC 1 untouched).
        if secondary_jobs:
            try:
                async with asyncio.timeout(_WARM_TOTAL_TIMEOUT):
                    await asyncio.gather(
                        *(_warm_one(dc, mid, bot) for dc, mid, bot in secondary_jobs)
                    )
            except asyncio.TimeoutError:
                diag_log(
                    f"Secondary-DC warm-up: hit {_WARM_TOTAL_TIMEOUT}s deadline, releasing"
                )
        diag_log(
            f"Media-session warm-up done: {warmed} session(s) warm across DCs {dc_order}"
        )
    except Exception as e:
        diag_log(f"Media-session warm-up failed: {e}")
    finally:
        # Always release cold fetches waiting on us — whether warm-up succeeded,
        # was skipped, or failed. They proceed best-effort under the lock.
        _media_sessions_warmed.set()
        # Pre-roll the newest films' head+tail into the disk cache in the
        # background, so the first open of each is a disk hit rather than a
        # cold Telegram fetch.
        try:
            count = int(os.environ.get("STREAM_PREROLL_STARTUP_COUNT", "6") or 0)
            if count > 0 and settings.telegram_storage_channel_id:
                from sqlalchemy import text as _sql_text
                from .database import async_session
                from .streaming import warm_file_cache_background

                async def _preroll_recent():
                    try:
                        async with async_session() as session:
                            # Prefer the film the viewer is actually resuming
                            # (latest watch_progress) over the newest upload.
                            rows = await session.execute(
                                _sql_text(
                                    "SELECT f.channel_message_id, f.file_size, "
                                    "MAX(w.position) AS position, "
                                    "MAX(w.duration) AS duration "
                                    "FROM files f "
                                    "LEFT JOIN watch_progress w ON w.file_id = f.id "
                                    "WHERE f.file_type = 'video' AND f.file_size > 0 "
                                    "GROUP BY f.id, f.channel_message_id, f.file_size, "
                                    "f.created_at "
                                    "ORDER BY COALESCE(MAX(w.updated_at), f.created_at) DESC, "
                                    "f.id DESC LIMIT :n"
                                ),
                                {"n": count},
                            )
                            for mid, size, position, duration in rows:
                                resume = None
                                if (
                                    position
                                    and duration
                                    and duration > 0
                                    and position > 5
                                    and position < duration - 30
                                ):
                                    resume = int(size * (position / duration))
                                warm_file_cache_background(
                                    settings.telegram_storage_channel_id,
                                    mid,
                                    size,
                                    resume_start=resume,
                                )
                    except Exception as e:
                        diag_log(f"Startup pre-roll skipped: {e}")

                _spawn(_preroll_recent())
        except Exception:
            pass


async def _retry_bot_0():
    """Retry main bot connection in background with exponential backoff."""
    for attempt in range(1, 11):
        await asyncio.sleep(min(30 * attempt, 300))  # 30s, 60s, ... up to 5min
        if clients[0].is_connected:
            diag_log("Bot 0 reconnected on retry attempt")
            return
        diag_log(f"Retrying bot 0 connection (attempt {attempt}/10)...")
        try:
            async with get_start_lock(0):
                await asyncio.wait_for(clients[0].start(), timeout=20)
            if clients[0].is_connected:
                me = await clients[0].get_me()
                diag_log(f"Bot 0 reconnected → @{me.username}")
                return
        except Exception as e:
            diag_log(f"Bot 0 retry {attempt} failed: {e}")
    diag_log("Bot 0 retry exhausted after 10 attempts — continuing without main bot")


async def stop_telegram_client():
    """Called from app lifespan — cancels tracked background tasks, then
    stops the full pool."""
    for t in list(_bg_tasks):
        t.cancel()
    if _bg_tasks:
        await asyncio.gather(*_bg_tasks, return_exceptions=True)
    await stop_all_clients()


# ── Message cache ────────────────────────────────────────────────────

# TTL + LRU from cachebox (Rust): entries expire after an hour and the cap
# evicts least-recently-used entries, so there is no per-call sweep to run.
# Messages in the storage channel never change, so a 1-hour TTL is safe.
MSG_CACHE_TTL = 3600  # 1 hour (messages in storage channel don't change)
_MSG_CACHE_MAX = 5000
_msg_cache: TTLCache = TTLCache(maxsize=_MSG_CACHE_MAX, global_ttl=MSG_CACHE_TTL)


def _msg_cache_key(message_id: int) -> tuple[int, int]:
    """Cache is keyed per-client (pool_index) so we never hand a Message
    fetched by helper bot N to a stream running on tg_client (bot 0)."""
    return (getattr(tg_client, "pool_index", 0), message_id)


def _prune_msg_cache():
    """Force the library's lazy TTL sweep (called by housekeeping)."""
    _msg_cache.expire()


def invalidate_message_cache(message_id: int):
    for key in [k for k in _msg_cache.keys() if k[1] == message_id]:
        _msg_cache.pop(key, None)


def invalidate_message_cache_batch(message_ids: list[int]):
    for mid in message_ids:
        invalidate_message_cache(mid)


# ── convenience helpers (always use tg_client) ───────────────────────


async def get_message_from_channel(message_id: int) -> Message:
    # get() honours the entry TTL, so an expired Message is never returned.
    key = _msg_cache_key(message_id)
    cached = _msg_cache.get(key)
    if cached is not None:
        return cached
    msg = await tg_client.get_messages(
        settings.telegram_storage_channel_id,
        message_id,
    )
    # Don't cache empty/missing messages — a transient fetch failure would
    # otherwise pin a useless (or wrong) result for the full TTL hour.
    if msg and not getattr(msg, "empty", False):
        _msg_cache.insert(key, msg)
    return msg


async def forward_to_storage_channel(message: Message) -> Message:
    return await message.copy(settings.telegram_storage_channel_id)


async def delete_from_storage_channel(message_ids: int | list[int]) -> bool:
    try:
        await tg_client.delete_messages(
            settings.telegram_storage_channel_id,
            message_ids,
        )
        return True
    except Exception:
        return False
