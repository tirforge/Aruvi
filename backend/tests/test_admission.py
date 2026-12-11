"""Admission client tests (queue logic lives in the Rust sidecar; the
Python side is a thin fail-open HTTP client — these pin that contract:
acquire mapping, 409/429 translation, release scheduling, fail-open)."""

import asyncio
import json

import httpx
import pytest

from app.admission import (
    AdmissionClient,
    AdmissionFull,
    AdmissionTimeout,
)


def _client(handler, **kw):
    return AdmissionClient(base_url="http://sidecar.test", transport=httpx.MockTransport(handler), **kw)


@pytest.mark.asyncio
async def test_acquire_ok_and_release_posts_ticket():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, json.loads(request.content or b"{}")))
        if request.url.path == "/acquire":
            return httpx.Response(200, json={"ticket": 7, "shared": True, "waited_ms": 250})
        return httpx.Response(200, json={"released": True})

    client = _client(handler)
    token = await client.acquire("msg:42")
    assert token.ticket == 7 and token.shared is True and token.waited_s == 0.25
    token.release()
    token.release()  # idempotent
    await asyncio.sleep(0)  # let the scheduled release run
    for t in list(client._release_tasks):
        await t
    assert ("/release", {"ticket": 7}) in calls


@pytest.mark.asyncio
async def test_timeout_maps_to_admission_timeout():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(409, json={"error": "timeout", "waited_ms": 120000, "waiting": 3})

    client = _client(handler)
    with pytest.raises(AdmissionTimeout) as ei:
        await client.acquire("msg:1")
    assert ei.value.position == 3 and ei.value.waited_s == 120.0


@pytest.mark.asyncio
async def test_full_maps_to_admission_full():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": "full", "waiting": 64, "max_waiting": 64})

    client = _client(handler)
    with pytest.raises(AdmissionFull) as ei:
        await client.acquire("msg:1")
    assert ei.value.waiting == 64 and ei.value.max_waiting == 64


@pytest.mark.asyncio
async def test_unreachable_sidecar_fails_open():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    client = _client(handler)
    token = await client.acquire("msg:9")
    assert token.ticket is None  # bypass token: stream proceeds ungated
    token.release()  # no-op, must not raise
    snap = await client.snapshot()
    assert snap["sidecar"] == "unreachable"


@pytest.mark.asyncio
async def test_disabled_client_never_calls_sidecar():
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("transport must not be called when disabled")

    client = _client(handler, enabled=False)
    token = await client.acquire("msg:9")
    assert token.ticket is None
    assert (await client.snapshot()) == {"enabled": False, "sidecar": "disabled"}


@pytest.mark.asyncio
async def test_snapshot_merges_sidecar_status():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"status": "ok", "active_files": 2, "waiting": 1})

    client = _client(handler)
    snap = await client.snapshot()
    assert snap["sidecar"] == "ok" and snap["active_files"] == 2 and snap["waiting"] == 1
