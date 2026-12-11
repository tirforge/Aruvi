"""Thin client for the admission sidecar — no queue logic lives here.

The actual FIFO queue is library code in the Rust sidecar
(``admission-sidecar/``, built on ``tokio::sync::Semaphore``, whose permits
are documented to be granted in request order). This module only speaks
HTTP to it and fails *open*: if the sidecar is missing/unreachable, streams
proceed ungated exactly as before this feature existed, so a sidecar
problem can never take playback down.

Why a sidecar instead of a Python library: no PyPI package with a C/Rust
core implements held-slot FIFO admission for asyncio (aiolimiter is pure
Python and rate-window semantics; governor/leaky-bucket crates are Rust
but also rate semantics); arq/taskiq (230/172 forks) are Redis job queues.
Tokio (3771 forks) is the most-forked native primitive that actually
queues permit waiters fairly.

Env knobs: ADMISSION_ENABLED=1, ADMISSION_PORT=7799,
ADMISSION_WAIT_TIMEOUT_S=90. Capacity knobs (ADMISSION_MAX_ACTIVE=5,
ADMISSION_MAX_WAITING=64) are read by the sidecar itself.
"""

import asyncio
import logging
import os
import time

import httpx

logger = logging.getLogger(__name__)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw not in ("0", "false", "no", "off")


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


class AdmissionFull(Exception):
    """The waiting line is full; reject fast instead of queueing unbounded."""

    def __init__(self, waiting: int, max_waiting: int):
        super().__init__(f"stream queue full ({waiting}/{max_waiting} waiting)")
        self.waiting = waiting
        self.max_waiting = max_waiting


class AdmissionTimeout(Exception):
    """Waited too long for a slot. ``position`` is the line length at timeout."""

    def __init__(self, position: int, waited_s: float):
        super().__init__(f"stream queue timeout after {waited_s:.1f}s (~{position} waiting)")
        self.position = position
        self.waited_s = waited_s


class AdmissionToken:
    """One granted slot (``ticket`` None = bypass/fail-open token)."""

    __slots__ = ("client", "key", "ticket", "shared", "waited_s", "released")

    def __init__(self, client, key, ticket=None, shared=False, waited_s=0.0):
        self.client = client
        self.key = key
        self.ticket = ticket
        self.shared = shared
        self.waited_s = waited_s
        self.released = False

    def release(self) -> None:
        if self.released:
            return
        self.released = True
        if self.client is not None and self.ticket is not None:
            self.client._schedule_release(self.ticket)


class AdmissionClient:
    """HTTP client for the admission sidecar. Fail-open everywhere."""

    def __init__(self, base_url: str | None = None, transport=None, enabled: bool | None = None):
        self.base_url = (base_url or os.environ.get("ADMISSION_BASE_URL")
                         or f"http://127.0.0.1:{os.environ.get('ADMISSION_PORT', '7799')}").rstrip("/")
        self._transport = transport
        self.enabled = _env_bool("ADMISSION_ENABLED", True) if enabled is None else enabled
        self.wait_timeout_s = _env_float("ADMISSION_WAIT_TIMEOUT_S", 90.0)
        self._http: httpx.AsyncClient | None = None
        self._release_tasks: set[asyncio.Task] = set()
        self._last_warn = 0.0

    def _ensure_http(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(base_url=self.base_url, transport=self._transport)
        return self._http

    def _warn_unreachable(self, exc: Exception) -> None:
        now = time.monotonic()
        if now - self._last_warn > 30:
            self._last_warn = now
            logger.warning(
                "admission sidecar unreachable (%s) — failing open, streams ungated", exc
            )

    async def acquire(self, key, timeout: float | None = None) -> AdmissionToken:
        """Two-phase: /join registers a wait entry (queue position), then
        /acquire long-polls the tokio semaphore carrying that waiter_id.
        Fail-open at every step: any transport trouble yields a bypass
        token rather than blocking playback."""
        key_str = str(key)
        if not self.enabled:
            return AdmissionToken(None, key_str)
        wait_s = self.wait_timeout_s if timeout is None else timeout
        http = self._ensure_http()
        # Phase 1: join (instant; shared films grant immediately here).
        try:
            join = await http.post(
                "/join", json={"key": key_str}, timeout=httpx.Timeout(5.0, connect=2.0)
            )
        except (httpx.HTTPError, TimeoutError) as e:
            self._warn_unreachable(e)
            return AdmissionToken(None, key_str)
        if join.status_code == 429:
            body = join.json()
            raise AdmissionFull(
                waiting=int(body.get("waiting", 0)),
                max_waiting=int(body.get("max_waiting", 0)),
            )
        if join.status_code != 200:
            logger.warning("admission join unexpected status %s — failing open", join.status_code)
            return AdmissionToken(None, key_str)
        join_body = join.json()
        if join_body.get("state") == "granted":
            return AdmissionToken(
                self, key_str,
                ticket=join_body.get("ticket"), shared=True,
                waited_s=float(join_body.get("waited_ms", 0)) / 1000.0,
            )
        waiter_id = join_body.get("waiter_id")
        # Phase 2: the actual FIFO wait on the semaphore.
        granted = False
        try:
            resp = await http.post(
                "/acquire",
                json={"key": key_str, "timeout_ms": int(wait_s * 1000), "waiter_id": waiter_id},
                timeout=httpx.Timeout(wait_s + 10, connect=2.0),
            )
            granted = resp.status_code == 200
        except (httpx.HTTPError, TimeoutError) as e:
            self._warn_unreachable(e)
            return AdmissionToken(None, key_str)
        finally:
            if not granted and waiter_id is not None:
                try:
                    await http.post("/leave", json={"waiter_id": waiter_id}, timeout=2.0)
                except Exception:
                    pass
        if resp.status_code == 200:
            granted = True
            body = resp.json()
            return AdmissionToken(
                self, key_str,
                ticket=body.get("ticket"), shared=bool(body.get("shared")),
                waited_s=float(body.get("waited_ms", 0)) / 1000.0,
            )
        if resp.status_code == 409:
            body = resp.json()
            raise AdmissionTimeout(
                position=int(body.get("waiting", 0)),
                waited_s=float(body.get("waited_ms", wait_s * 1000)) / 1000.0,
            )
        if resp.status_code == 429:
            body = resp.json()
            raise AdmissionFull(
                waiting=int(body.get("waiting", 0)),
                max_waiting=int(body.get("max_waiting", 0)),
            )
        logger.warning("admission sidecar unexpected status %s — failing open", resp.status_code)
        return AdmissionToken(None, key_str)

    async def position_for(self, key) -> dict:
        """Queue position snapshot for ``key`` (display polling).

        Returns {state: active|waiting|idle, position, waiting, ...};
        state "unknown" when the sidecar is unreachable (fail-open: the
        caller should just start playback)."""
        if not self.enabled:
            return {"enabled": False, "state": "unknown"}
        try:
            resp = await self._ensure_http().get(
                "/position-by-key", params={"key": str(key)}, timeout=0.8
            )
            if resp.status_code == 200:
                return {"enabled": True, **resp.json()}
        except Exception:
            pass
        return {"enabled": True, "state": "unknown", "position": 0, "waiting": 0}

    def _schedule_release(self, ticket: int) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        task = loop.create_task(self._release(ticket))
        self._release_tasks.add(task)
        task.add_done_callback(self._release_tasks.discard)

    async def _release(self, ticket: int) -> None:
        try:
            await self._ensure_http().post("/release", json={"ticket": ticket}, timeout=5.0)
        except Exception:
            pass  # sidecar gone: its permits died with it; nothing to undo

    async def snapshot(self) -> dict:
        if not self.enabled:
            return {"enabled": False, "sidecar": "disabled"}
        try:
            resp = await self._ensure_http().get("/status", timeout=0.8)
            if resp.status_code == 200:
                return {"enabled": True, "sidecar": "ok", **resp.json()}
        except Exception:
            pass
        return {"enabled": True, "sidecar": "unreachable", "base_url": self.base_url}


admission_client = AdmissionClient()
