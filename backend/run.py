"""Bootstrap for uvicorn with capture_signals disabled (Python 3.13 workaround)."""

import asyncio
import contextlib
import gc
import logging
import os
import time
import ctypes
import uvicorn
import uvicorn.server as uvs

from dotenv import load_dotenv

load_dotenv()

# Same guard as app/main.py: musl/Alpine images and non-glibc hosts have no
# libc.so.6, and a hard CDLL at import time used to abort the whole server
# before it could start.
try:
    _libc = ctypes.CDLL("libc.so.6")
except OSError:
    _libc = None
_log = logging.getLogger("run")

uvs.Server.capture_signals = lambda self: contextlib.nullcontext()

os.chdir(os.path.dirname(os.path.abspath(__file__)))
from app.main import app
from app.streaming import (
    _cache_manager,
    _forward_streams,
    _cache_finished_at,
    CACHE_TTL,
)
from app.telegram import _prune_msg_cache


async def _periodic_housekeeping():
    """Every 60s: release free memory, evict stale stream caches, prune msg cache."""

    def _gc_and_trim():
        gc.collect()
        # malloc_trim is a glibc extension; skipping it must never break the
        # housekeeping loop (an unguarded call killed it for the process
        # lifetime on non-glibc builds).
        if _libc is not None:
            try:
                _libc.malloc_trim(0)
            except Exception:
                pass

    while True:
        await asyncio.sleep(60)
        # gc.collect over a large heap stalls the loop for tens of ms — run it
        # off the event loop so active streams never blip.
        await asyncio.to_thread(_gc_and_trim)
        try:
            now = time.monotonic()
            # Active streams — never evict
            active = set(_forward_streams.keys())  # keys are (chat_id, message_id)
            # Recently finished streams — keep for CACHE_TTL (10min) for resume after network drop
            for key, finished_at in list(_cache_finished_at.items()):
                if now - finished_at < CACHE_TTL:
                    active.add(key)
                else:
                    _cache_finished_at.pop(key, None)
            freed = _cache_manager.clear_all(exclude_keys=active)
            if freed:
                _log.info(
                    "Housekeeping: freed %.1f MB from stale caches", freed / 1024 / 1024
                )
        except Exception as e:
            _log.warning("Housekeeping cache eviction error: %s", e)
        try:
            _prune_msg_cache()
        except Exception as e:
            _log.warning("Housekeeping msg cache prune error: %s", e)
        try:
            _ensure_admission_sidecar()
        except Exception as e:
            _log.warning("Housekeeping admission watchdog error: %s", e)


config = uvicorn.Config(
    app,
    # SERVER_HOST env (config): set 127.0.0.1 when behind a tunnel so
    # the origin port isn't directly reachable bypassing it.
    host=os.environ.get("SERVER_HOST", "0.0.0.0"),
    port=int(os.environ.get("SERVER_PORT", "7680")),
    log_level="info",
    access_log=False,
)
server = uvs.Server(config)


_ADMISSION_PROC = None
_ADMISSION_BIN_MISSING = False


def _start_admission_sidecar():
    """Spawn the Rust admission sidecar (tokio fair semaphore) if present.

    The Python client fails open when it is unreachable, so a missing or
    crashing sidecar degrades to the pre-queue behaviour, never an outage.
    """
    import shutil
    import subprocess

    global _ADMISSION_PROC, _ADMISSION_BIN_MISSING
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.environ.get("ADMISSION_SIDECAR_BIN", ""),
        os.path.join(here, "aruvi-admission"),
        os.path.join(here, "..", "admission-sidecar", "aruvi-admission"),
        "/usr/local/bin/aruvi-admission",
        shutil.which("aruvi-admission") or "",
    ]
    bin_path = next(
        (c for c in candidates if c and os.path.isfile(c) and os.access(c, os.X_OK)), None
    )
    if not bin_path:
        _ADMISSION_BIN_MISSING = True
        _log.info("admission sidecar binary not found — admission queue fail-open (ungated)")
        return None
    try:
        proc = subprocess.Popen([bin_path], start_new_session=True)
    except OSError as e:
        _log.warning("admission sidecar failed to start (%s) — failing open", e)
        return None
    _ADMISSION_PROC = proc
    _log.info("admission sidecar started pid=%s bin=%s", proc.pid, bin_path)

    def _stop():
        try:
            proc.terminate()
        except Exception:
            pass

    import atexit

    atexit.register(_stop)
    return proc


def _ensure_admission_sidecar():
    """Watchdog (called from housekeeping every 60s): respawn the sidecar
    if it died. No-op when disabled or when no binary exists at all —
    the client already fails open in those cases."""
    if os.environ.get("ADMISSION_ENABLED", "1").strip().lower() in ("0", "false", "no", "off"):
        return
    if _ADMISSION_BIN_MISSING:
        return
    proc = _ADMISSION_PROC
    if proc is not None and proc.poll() is None:
        return
    if proc is not None:
        _log.warning("admission sidecar died (exit=%s) — respawning", proc.poll())
    _start_admission_sidecar()


async def run():
    from app.utils import spawn_background

    _start_admission_sidecar()
    spawn_background(_periodic_housekeeping())
    await server.serve()


try:
    import uvloop

    asyncio.set_event_loop_policy(uvloop.EventLoopPolicy())
except ImportError:
    pass
asyncio.run(run())
