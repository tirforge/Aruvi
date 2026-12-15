"""
FastAPI main application with Telegram MTProto client lifecycle.
"""

import asyncio
import ctypes
import gc
import logging
import mimetypes
import os
from contextlib import asynccontextmanager

try:
    _libc = ctypes.CDLL("libc.so.6")
except OSError:
    _libc = None
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from fastapi.staticfiles import StaticFiles

from .config import get_settings
from .database import init_db
from .disk_cache import _disk_cache
from .rate_limit import limiter
from .telegram import start_telegram_client, stop_telegram_client
from .status import get_status, attach_ring_handler, clear_logs, maybe_oom_clear
from .streaming import _evict_idle_ram_caches
from .utils import bearer_token_matches
from .compression import SelectiveCompressionMiddleware
from .http_headers import accepts_encoding, pick_content_encoding
from .json_response import OrjsonResponse
from .static_allowlist import build_static_allowlist
from .routers.admin import get_current_admin

from .routers import (
    files_router,
    folders_router,
    streaming_router,
    auth_router,
    tv_router,
    admin_router,
    gdrive_router,
    legal_router,
    diagnostic_router,
    grab_router,
    subtitles_router,
    setup_router,
)  # JT

# Import bot to register handlers
from . import bot  # noqa

logging.getLogger("pyrogram").setLevel(logging.WARNING)
logging.getLogger("pyrogram.dispatcher").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan - start/stop Telegram client and init DB."""
    logger.info("Starting TelePlay Backend...")
    gc.collect(2)
    gc.freeze()
    gc.set_threshold(50000, gc.get_threshold()[1], gc.get_threshold()[2])
    await init_db()
    logger.info("Database initialized")
    attach_ring_handler()
    startup_task = await start_telegram_client()
    logger.info("Telegram client started")

    # Start background tasks
    cleanup_task = asyncio.create_task(_cleanup_expired_codes())
    oom_task = asyncio.create_task(_oom_guard_loop())
    disk_sweep_task = asyncio.create_task(_disk_cache_sweep_loop())

    yield

    oom_task.cancel()
    cleanup_task.cancel()
    startup_task.cancel()
    disk_sweep_task.cancel()
    # gather(return_exceptions=True) so per-task CancelledError results are
    # collected, not swallowed — shutdown always proceeds to client stop.
    await asyncio.gather(oom_task, cleanup_task, startup_task, disk_sweep_task,
                         return_exceptions=True)

    logger.info("Shutting down...")
    await stop_telegram_client()
    logger.info("Telegram client stopped")


async def _cleanup_expired_codes():
    """Periodically delete expired login codes."""
    from .database import async_session
    from .models import LoginCode
    from sqlalchemy import delete

    while True:
        try:
            await asyncio.sleep(300)  # every 5 minutes
            # Naive-UTC cutoff matching the app's timestamp convention
            # (models._utcnow) — func.now() on PostgreSQL returns a
            # timestamptz that skews the comparison unless the session
            # timezone is UTC.
            from datetime import datetime, timezone

            cutoff = datetime.now(timezone.utc).replace(tzinfo=None)
            async with async_session() as db:
                await db.execute(delete(LoginCode).where(LoginCode.expires_at < cutoff))
                await db.commit()
        except asyncio.CancelledError:
            raise
        except Exception:
            pass


async def _oom_guard_loop():
    """Check memory every 15s and clear caches if above 65%."""

    def _gc_and_trim():
        gc.collect()
        if _libc is not None:
            try:
                _libc.malloc_trim(0)
            except Exception:
                pass

    while True:
        try:
            await asyncio.sleep(15)
            maybe_oom_clear()
            # Full collection on a large heap stalls the loop for tens of ms —
            # run it (and the trim) off the event loop.
            await asyncio.to_thread(_gc_and_trim)
        except asyncio.CancelledError:
            raise
        except Exception:
            pass


async def _disk_cache_sweep_loop():
    """Periodically enforce disk cache TTL/size cap and RAM cache TTL retention."""
    while True:
        try:
            await asyncio.sleep(300)
            freed = await asyncio.to_thread(_disk_cache.sweep)
            if freed:
                logger.info("Disk cache sweep freed %.1f MB", freed / 1024 / 1024)
            _evict_idle_ram_caches()
        except asyncio.CancelledError:
            raise
        except Exception:
            pass


app = FastAPI(
    title="TelePlay API",
    description="Stream files from Telegram to Android TV and Web",
    version="1.0.0",
    lifespan=lifespan,
    # Public API schema (/docs, /redoc, /openapi.json) is free recon for
    # attackers (every route + parameter). Clients don't need it.
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    # orjson (Rust) encodes every API payload: ~6x faster than json.dumps on a
    # 400-file /api/files response (scripts/bench_json.py) and ~8% smaller,
    # with wheels for x86_64 + aarch64.
    default_response_class=OrjsonResponse,
)

# Add rate limiter to app state
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


# Content-Security-Policy for the SPA shell. script-src is 'self' plus
# 'wasm-unsafe-eval' (movi-player compiles WASM) plus SHA-256 hashes of
# the two inline boot scripts in frontend/index.html — recompute them
# (base64 sha256 of the exact <script> contents in the built
# index.html) whenever those inline scripts change, or the browser
# will (correctly) refuse to run them. media/connect allow https:
# because grabbed-file previews stream from external HTTPS URLs.
_CSP = (
    "default-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com "
    "'sha256-P9cyZ+jGmaX/RdPB0kagwg2Pkq5C0YOKa22zpKwUFyU=' "
    "'sha256-a9tCDnJ2TD85VsVSZKPQlqFxz0e07uDQoELRt84ks40='; "
    # fonts.googleapis/gstatic: movi-player @imports Inter from Google
    # Fonts (vendored engine UI font); without the allowlist Chrome logs
    # a CSP violation and the player falls back to a system font.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "img-src 'self' data: blob: https:; "
    "media-src 'self' blob: https:; "
    "connect-src 'self' https: wss:; "
    "font-src 'self' data: https://fonts.gstatic.com; "
    "worker-src 'self' blob:; "
    "manifest-src 'self'; "
    "frame-ancestors 'self'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "object-src 'none'"
)


class SecurityHeadersMiddleware:
    """Pure-ASGI middleware that injects security headers.

    Deliberately NOT a BaseHTTPMiddleware: on an upstream exception after the
    response body has started (e.g. a stream aborting mid-transfer),
    BaseHTTPMiddleware re-sends a final empty body, which makes uvicorn raise
    "Response content shorter than Content-Length". A plain ASGI middleware
    lets the exception propagate straight to uvicorn, which just closes the
    connection cleanly.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                headers = [
                    *message["headers"],
                    (b"x-made-with", b"love"),
                    (b"x-powered-by", b"Aruvi <3"),
                    (b"x-content-type-options", b"nosniff"),
                    (b"x-frame-options", b"SAMEORIGIN"),
                    (b"x-xss-protection", b"1; mode=block"),
                    (b"referrer-policy", b"strict-origin-when-cross-origin"),
                    (b"strict-transport-security", b"max-age=31536000; includeSubDomains"),
                    (b"permissions-policy", b"camera=(), microphone=(), geolocation=(), payment=()"),
                ]
                path = scope.get("path", "")
                # Hashed Vite assets never change under their URL: cache
                # them immutably at the origin so repeat visits skip the
                # (busy, single-box) origin entirely.
                if path.startswith("/assets/") and not any(
                    k.lower() == b"cache-control" for k, _v in message["headers"]
                ):
                    headers.append(
                        (b"cache-control", b"public, max-age=31536000, immutable")
                    )
                # CSP only on HTML documents (API/media responses don't
                # need it and one legacy operator page carries its own
                # inline script we don't control hashes for).
                is_html = any(
                    k.lower() == b"content-type" and b"text/html" in v.lower()
                    for k, v in message["headers"]
                )
                legacy_page = path.startswith(
                    ("/status", "/download", "/gdrive/", "/privacy", "/terms")
                )
                if is_html and not legacy_page:
                    headers.append((b"content-security-policy", _CSP.encode()))
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_wrapper)


app.add_middleware(SelectiveCompressionMiddleware, minimum_size=1024)
app.add_middleware(SecurityHeadersMiddleware)

# CORS middleware - added LAST so it runs FIRST (outermost) per python:S8414.
# Preflight/actual CORS handling must precede GZip and SecurityHeaders.
# List allowed origins explicitly instead of using "*"
allowed_origins = [
    settings.web_base_url,
    "https://REDACTED_DOMAIN",
]
if settings.cors_allow_localhost:
    # Dev-only (CORS_ALLOW_LOCALHOST=true in .env): credentialed CORS
    # for Vite dev servers. Off by default in production.
    allowed_origins += [
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:5173",
    ]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    # NOTE: Do NOT use allow_origin_regex=".*" together with allow_credentials=True.
    # That combination lets any origin make credentialed requests (CSRF/credential
    # theft). Cast receivers fetch media from varied origins, but those requests are
    # non-credentialed and are already covered by the explicit "Access-Control-Allow-Origin: *"
    # headers set per-response on the streaming endpoints below. Authenticated web
    # dashboard traffic stays restricted to `allowed_origins`.
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "Accept",
        "Range",
        "Accept-Encoding",
        # Admin Stats room sends the env DEBUG_PASSWORD here, separate from
        # the JWT that already occupies Authorization.
        "X-Stats-Password",
    ],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length", "Content-Type"],
)


# Include routers
app.include_router(auth_router, prefix="/api")
app.include_router(files_router, prefix="/api")
app.include_router(folders_router, prefix="/api")
app.include_router(streaming_router, prefix="/api")
app.include_router(tv_router, prefix="/api")
app.include_router(admin_router, prefix="/api")
app.include_router(gdrive_router, prefix="/api")
app.include_router(legal_router)
app.include_router(diagnostic_router, prefix="/api")  # WH
app.include_router(grab_router, prefix="/api")  # YQ
app.include_router(subtitles_router, prefix="/api")
app.include_router(setup_router, prefix="/api")  # one-shot session generator


@app.head("/health", include_in_schema=False)
async def health_head():
    """HEAD handler for load balancer probes."""
    return ""


def _server_mood(now=None) -> str:
    from datetime import datetime

    now = now or datetime.now()
    if now.weekday() == 4:
        return "popcorn ready — it's Friday"
    if 2 <= now.hour < 5:
        return "projecting quietly"
    if now.hour < 12:
        return "morning matinee"
    return "made with love"


@app.get("/health")
async def health():
    """Health check with client connection status."""
    from .telegram import tg_client
    from .admission import admission_client

    return {
        "status": "healthy",
        "client_connected": tg_client.is_connected if tg_client else False,
        "made_with": "love you >3000",
        "mood": _server_mood(),
        "admission": await admission_client.snapshot(),
    }


@app.get("/ilovearuvi", include_in_schema=False)
async def ilovearuvi(request: Request, format: str = "auto"):
    """Seasonal greeting: a procedurally generated letter, as a scroll.

    Letters are composed in-repo by app.greetings (fragment banks) —
    no external API. ``?format=text`` returns the scroll as plain text,
    ``?format=json`` the JSON envelope. The default (``auto``) serves
    browsers (browser UA + html accept) a formatted HTML page — raw JSON
    collapses the letter's newlines into visible ``\\n`` escapes on one
    line — while tools (curl/Postman) get the plain-text scroll (Postman
    renders JSON string newlines as literal ``\\n`` escapes, which reads
    as broken). ``?format=json`` remains the machine envelope.
    """
    from .greetings import generate_letter, scrollify

    files = users = 0
    try:
        from sqlalchemy import func, select

        from .database import async_session
        from .models import File, User

        async with async_session() as db:
            files = (await db.execute(select(func.count()).select_from(File))).scalar() or 0
            users = (await db.execute(select(func.count()).select_from(User))).scalar() or 0
    except Exception:
        pass
    mood = _server_mood()
    scroll = scrollify(generate_letter(films=files, users=users, mood=mood))
    if format == "text":
        from fastapi.responses import PlainTextResponse

        return PlainTextResponse(scroll)
    _ua = request.headers.get("user-agent", "").lower()
    _accept = request.headers.get("accept", "")
    _is_browser = (
        any(tok in _ua for tok in ("mozilla/", "chrome/", "safari/", "firefox/", "edg/"))
        and "text/html" in _accept
    )
    if format == "html" or (format == "auto" and _is_browser):
        from html import escape as _esc

        from fastapi.responses import HTMLResponse

        return HTMLResponse(
            content=(
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">"
                "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                "<title>Aruvi</title><style>"
                "body{margin:0;background:#0d0f11;color:#e8e6df;display:flex;"
                "min-height:100vh;align-items:center;justify-content:center;padding:24px}"
                "pre{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;"
                "line-height:1.55;overflow-x:auto;max-width:100%}"
                "@media (max-width:640px){pre{font-size:10.5px}}"
                "</style></head><body><pre>"
                + _esc(scroll)
                + "</pre></body></html>"
            )
        )
    if format == "auto":
        # Tools default: plain-text scroll. Postman/curl render raw JSON
        # string values with literal \n escapes on one line (reads broken);
        # text renders line-by-line everywhere. ?format=json opts into the
        # envelope explicitly.
        from fastapi.responses import PlainTextResponse

        return PlainTextResponse(scroll)
    return {
        "message": "I love you — and so does this server. Made with love.",
        "letter": scroll,
        "letter_lines": scroll.splitlines(),
        "stats": {"films": files, "cinephiles": users, "mood": mood},
        "hint": "Psst — on the web UI, try the Konami code: up up down down left right left right B A",
        "made_with": "love you >3000",
    }


@app.get("/iloveyou", include_in_schema=False)
async def iloveyou(request: Request, format: str = "text", name: str | None = None, w: int = 46):
    """Hidden gem: a personal love-letter scroll. No auth — some letters
    are meant to be found by anyone curious enough to look.

    Tools only: browser-like requests (browser UA + html accept, i.e.
    someone typing the URL into Chrome) get a plain 404, so the letter
    stays invisible on the website; curl/Postman/tools pass through.
    """
    _ua = request.headers.get("user-agent", "").lower()
    _accept = request.headers.get("accept", "")
    _is_browser = (
        any(tok in _ua for tok in ("mozilla/", "chrome/", "safari/", "firefox/", "edg/"))
        and "text/html" in _accept
    )
    if _is_browser:
        import glob as _glob
        import os as _os

        from fastapi.responses import HTMLResponse

        # Browser face follows the website design system exactly (dark
        # booth tokens from frontend/src/index.css: surface rgb(13 15
        # 17), hairline borders, accent rgb(61 139 255); fonts via the
        # site's own /fonts/fonts.css — Agrave Pro display, Google Sans
        # text, IBM Plex Mono labels; ticket/glass-card layout like the
        # login and error screens) — a locked door, not a bare error page.
        _logo_matches = sorted(
            _glob.glob(_os.path.join("app/static/assets", "logo-*.png"))
        )
        _logo_src = (
            "/assets/" + _os.path.basename(_logo_matches[0])
            if _logo_matches
            else "/favicon.ico"
        )
        return HTMLResponse(
            content=(
                "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">"
                "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                "<title>403 — Aruvi</title>"
                "<link rel=\"stylesheet\" href=\"/fonts/fonts.css\"><style>"
                ":root{--line:rgba(242,239,233,.10);--line-2:rgba(242,239,233,.20);"
                "--accent:61 139 255;--surface:13 15 17;"
                "--font-sans:'Google Sans',Inter,system-ui,-apple-system,'Segoe UI',sans-serif;"
                "--font-display:'Agrave Pro','Iowan Old Style',Georgia,serif;"
                "--font-mono:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}"
                "*{box-sizing:border-box}"
                "body{margin:0;min-height:100vh;display:grid;place-items:center;"
                "background:#08090a;color:rgb(242,239,233);font-family:var(--font-sans);padding:24px}"
                ".glow{position:fixed;inset:0 0 auto 0;height:440px;pointer-events:none;"
                "background:radial-gradient(60% 100% at 50% 0%,rgb(var(--accent)/.10),transparent 70%)}"
                ".card{position:relative;width:100%;max-width:420px;"
                "background-color:rgb(var(--surface));border:1px solid var(--line);"
                "border-radius:8px;overflow:hidden}"
                ".head{text-align:center;padding:32px 32px 24px}"
                ".logo{width:38px;height:38px;border-radius:6px;background:#101114;"
                "object-fit:contain;padding:2px}"
                ".brand{font-family:var(--font-display);font-size:30px;line-height:1;margin:12px 0 0}"
                ".eye{font-family:var(--font-mono);font-size:11.5px;color:#8b8d90;margin:8px 0 0}"
                ".tear{border-top:1px dashed var(--line-2)}"
                ".body{padding:26px 32px 30px;text-align:left}"
                ".kicker{font-family:var(--font-mono);font-size:10.5px;letter-spacing:.18em;"
                "text-transform:uppercase;color:rgb(var(--accent));margin:0 0 10px}"
                ".msg{font-family:var(--font-display);font-size:24px;line-height:1.3;margin:0 0 10px}"
                ".sub{color:#a8a9a4;font-size:13.5px;line-height:1.6;margin:0 0 24px}"
                ".btn{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;"
                "background:transparent;color:rgb(242,239,233);border:1px solid var(--line-2);"
                "border-radius:7px;padding:.7rem 1.3rem;font-family:var(--font-sans);"
                "font-size:16px;font-weight:500;line-height:1.2;text-decoration:none;"
                "transition:background-color .16s ease,border-color .16s ease}"
                ".btn:hover{background:rgba(242,239,233,.05);border-color:rgba(242,239,233,.4)}"
                "</style></head><body><div class=\"glow\"></div><main class=\"card\">"
                "<div class=\"head\">"
                f"<img class=\"logo\" src=\"{_logo_src}\" alt=\"\">"
                "<p class=\"brand\">Aruvi</p>"
                "<p class=\"eye\">Private film library</p>"
                "</div><div class=\"tear\"></div>"
                "<div class=\"body\">"
                "<p class=\"kicker\">403 · Forbidden</p>"
                "<p class=\"msg\">Not for you — only the intended one.</p>"
                "<p class=\"sub\">This page is locked, and it is not for any other eyes.</p>"
                "<a class=\"btn\" href=\"/\">Go to Aruvi home</a>"
                "</div></main></body></html>"
            ),
            status_code=403,
        )

    from .greetings import (
        colorize_sacred,
        generate_special_letter,
        markdown_letter,
        scrollify_sacred,
    )

    files = users = 0
    try:
        from sqlalchemy import func, select

        from .database import async_session
        from .models import File, User

        async with async_session() as db:
            files = (await db.execute(select(func.count()).select_from(File))).scalar() or 0
            users = (await db.execute(select(func.count()).select_from(User))).scalar() or 0
    except Exception:
        pass
    mood = _server_mood()
    plain = generate_special_letter(
        name=name or "", films=files, users=users, mood=mood
    )
    scroll = scrollify_sacred(plain, width=max(32, min(100, w)))
    # Tools only (curl/Postman): no website UI for this endpoint.
    # The letter is served with status 403 in every format — bare
    # `curl /iloveyou` reads beautifully in a terminal (body shows
    # despite the status), Postman shows it in the body tab too.
    # ?format=json gives the structured form, ?format=md Markdown;
    # real curl gets the ANSI-gold scroll, ?w= sets its width (32-100).
    if format == "md":
        from fastapi.responses import PlainTextResponse

        return PlainTextResponse(
            markdown_letter(plain),
            media_type="text/markdown; charset=utf-8",
            status_code=403,
        )
    if format != "json":
        from fastapi.responses import PlainTextResponse

        if "curl/" in _ua:
            return PlainTextResponse(colorize_sacred(scroll), status_code=403)
        return PlainTextResponse(scroll, status_code=403)
    return JSONResponse(
        content={
            "message": "For you only. Made with love.",
            "letter": scroll,
            "stats": {"films": files, "cinephiles": users, "mood": mood},
            "made_with": "love you >3000",
        },
        status_code=403,
    )


@app.get("/teapot", include_in_schema=False)
async def teapot():
    """RFC 2324 homage: a teapot refuses to brew coffee (418)."""
    return JSONResponse(
        status_code=418,
        content={
            "detail": "I'm a teapot",
            "short_and_stout": "Here is my handle, here is my spout — I stream films, not coffee.",
            "made_with": "love",
        },
    )


@app.get("/diag")
@limiter.limit("10/minute")
async def diagnostic(request: Request):
    """Diagnostic endpoint (logs, client status, env info)."""
    auth = request.headers.get("Authorization", "")
    if not bearer_token_matches(auth, settings.debug_password):
        raise HTTPException(status_code=401, detail="Invalid debug token")
    from .telegram import tg_client, clients, get_diag_logs

    return {
        "client_connected": tg_client.is_connected if tg_client else False,
        "num_clients": len(clients),
        "logs": get_diag_logs(),
    }


@app.get("/api/diag/bot-test")
@limiter.limit("10/minute")
async def diag_bot_test(request: Request):
    auth = request.headers.get("Authorization", "")
    if not bearer_token_matches(auth, settings.debug_password):
        raise HTTPException(status_code=401, detail="Invalid debug token")
    from .telegram import tg_client
    import inspect

    result = {
        "client_connected": tg_client.is_connected if tg_client else False,
        "client_initialized": tg_client.is_initialized if tg_client else False,
        "dispatcher_workers": len(tg_client.dispatcher.handler_worker_tasks)
        if tg_client
        else 0,
    }
    handler_counts = {}
    for group, hs in tg_client.dispatcher.groups.items():
        handler_counts[str(group)] = [
            {
                "type": type(h).__name__,
                "callback": h.callback.__name__
                if inspect.isfunction(h.callback)
                else str(h.callback)[:50],
            }
            for h in hs
        ]
    result["handler_groups"] = handler_counts
    try:
        me = await tg_client.get_me()
        result["bot_username"] = me.username
        result["bot_id"] = me.id
    except Exception:
        logger.warning("diag bot-test get_me failed", exc_info=True)
        result["get_me_error"] = "lookup failed (see server logs)"
    try:
        dc_id = await tg_client.storage.dc_id()
        result["dc_id"] = dc_id
        is_bot = await tg_client.storage.is_bot()
        result["is_bot"] = is_bot
        user_id = await tg_client.storage.user_id()
        result["user_id"] = user_id
    except Exception:
        logger.warning("diag bot-test storage lookup failed", exc_info=True)
        result["storage_error"] = "storage lookup failed (see server logs)"
    return result


@app.get("/api/diag/bot-send")
@limiter.limit("10/minute")
async def diag_bot_send(request: Request, chat_id: int = 0):
    auth = request.headers.get("Authorization", "")
    if not bearer_token_matches(auth, settings.debug_password):
        raise HTTPException(status_code=401, detail="Invalid debug token")
    if not chat_id:
        return {"error": "pass ?chat_id=YOUR_TELEGRAM_ID"}
    from .telegram import tg_client

    try:
        msg = await tg_client.send_message(
            chat_id, "🧪 Bot test message — if you see this, sending works!"
        )
        return {"sent": True, "message_id": msg.id}
    except Exception:
        logger.warning("diag bot-send failed", exc_info=True)
        return {"sent": False, "error": "send failed (see server logs)"}


@app.get("/api/v")
async def api_v():
    return {"v": 2}


def _has_debug_auth(request: Request) -> bool:
    auth = request.headers.get("Authorization", "")
    return bearer_token_matches(auth, settings.debug_password)


@app.get("/api/status")
async def api_status(request: Request):
    status = await get_status()
    if not _has_debug_auth(request):
        # Public dashboard mode: metrics stay visible, but logs and per-video
        # entries leak chat/message IDs, so strip them for unauthenticated viewers.
        status["logs"] = []
        status["bots"] = []
        cache = status.get("cache")
        if isinstance(cache, dict):
            cache["per_video"] = []
            cache["forward"] = None
    return status


@app.get("/stats")
@app.get("/api/stats")
async def stats(request: Request, _admin=Depends(get_current_admin)):
    """Full system snapshot for the admin-only Stats room.

    A valid **admin** JWT (``get_current_admin``) is the only lock: once
    signed in as an administrator the booth opens directly, no second
    password. The payload includes logs and per-video cache entries, so
    it must never be reachable by ordinary users or the public dashboard.
    """
    payload = await get_status()
    payload["privileged"] = True
    return payload


@app.post("/api/status/clear-logs")
@limiter.limit("10/minute")
async def api_clear_logs(request: Request):
    if not _has_debug_auth(request):
        raise HTTPException(status_code=401, detail="Invalid debug token")
    clear_logs()
    return {"status": "ok"}


@app.get("/status", include_in_schema=False)
async def status_page():
    if os.path.exists("app/static/status.html"):
        return FileResponse("app/static/status.html")
    return JSONResponse(status_code=404, content={"detail": "Not found"})


if os.path.exists("app/static/assets"):
    app.mount("/assets", StaticFiles(directory="app/static/assets"), name="assets")

NO_CACHE_HEADERS = {"Cache-Control": "no-cache, no-store, must-revalidate"}


@app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
async def index():
    if os.path.exists("app/static/index.html"):
        return FileResponse("app/static/index.html", headers=NO_CACHE_HEADERS)
    return JSONResponse(status_code=404, content={"detail": "Not found"})


@app.get("/download", include_in_schema=False)
async def download_page():
    if os.path.exists("app/static/download.html"):
        return FileResponse("app/static/download.html", headers=NO_CACHE_HEADERS)
    return JSONResponse(status_code=404, content={"detail": "Not found"})


@app.post("/telegram-tools/download-env", include_in_schema=False)
async def download_env(request: Request):
    """Save the tools page's .env snippet with an exact filename.

    Blob downloads get ".txt" appended by Chrome (MIME mismatch), so the
    page POSTs the snippet text here and the attachment disposition
    filename is honored verbatim. Also accepts the hidden form field
    ``content`` used for the real (non-probe) download submission.
    """
    raw = (await request.body())[:1_000_000]
    text = raw.decode("utf-8", "replace")
    if "content=" in text[:32]:
        from urllib.parse import parse_qs

        parsed = parse_qs(text)
        if parsed.get("content"):
            text = parsed["content"][0]
    # octet-stream on purpose: text/plain makes Chrome append ".txt" to
    # the .env extension even for disposition downloads.
    return Response(
        content=text,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": 'attachment; filename="aruvi.env"',
            "Cache-Control": "no-store",
        },
    )


# Servable static files, walked once at startup: {url path: abs file path}.
# serve_spa ONLY serves map entries, so the response file never derives
# from user input — traversal payloads just miss the lookup below.
STATIC_ALLOWLIST = build_static_allowlist()


def _is_spa_bypass(full_path: str) -> bool:
    """Reject API routes and traversal payloads before the allowlist lookup."""
    return (
        full_path == "api"
        or full_path.startswith("api/")
        or ".." in full_path
    )


def _resolve_static(
    static_file_path: str | None,
) -> tuple[str | None, str | None, str | None]:
    """Resolve an allowlisted path to (plain, gz-or-None, br-or-None).

    Builder never allowlists a symlink, but re-check here: a link planted
    after startup (or a symlinked precompressed sibling) would otherwise be
    followed by FileResponse out of app/static.
    """
    if not static_file_path or not os.path.isfile(static_file_path):
        return None, None, None
    if os.path.islink(static_file_path):
        return None, None, None

    def sibling(suffix: str) -> str | None:
        path = static_file_path + suffix
        if os.path.isfile(path) and not os.path.islink(path):
            return path
        return None

    return static_file_path, sibling(".gz"), sibling(".br")


def _accepts_encoding(accept_encoding: str, coding: str) -> bool:
    """True when the client accepts *coding* (q-values and ``*`` honoured)."""
    return accepts_encoding(accept_encoding, coding)


def _spa_index_exists() -> bool:
    """Check the SPA fallback exists (runs off the event loop via to_thread)."""
    return os.path.exists("app/static/index.html")


def _encoded_response(
    static_file: str, encoded_file: str, encoding: str, extra_headers: dict | None = None
) -> FileResponse:
    """Build a precompressed-sibling response (~30% smaller on the wire for br)."""
    media_type = mimetypes.guess_type(static_file)[0] or "application/octet-stream"
    headers = {"Content-Encoding": encoding, "Vary": "Accept-Encoding"}
    if extra_headers:
        headers.update(extra_headers)
    return FileResponse(
        encoded_file,
        media_type=media_type,
        headers=headers,
    )


@app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
async def serve_spa(request: Request, full_path: str):
    """Serve the React SPA for any non-API routes."""
    if _is_spa_bypass(full_path):
        raise HTTPException(status_code=404, detail="Not found")

    # Stats + precompressed lookups off the event loop (slow disks under
    # load would stall active streams).
    # Allowlist lookup (not path containment): static_file_path comes from
    # the startup map, never from user input, so "..", absolute paths and
    # symlink escapes can't reach FileResponse.
    static_file_path = STATIC_ALLOWLIST.get(full_path or "")
    if static_file_path is None and full_path in ("telegram-tools", "telegram-tools/"):
        # Directory URL for the session-generator page: serve its index
        # instead of falling through to the SPA shell.
        static_file_path = STATIC_ALLOWLIST.get("telegram-tools/index.html")

    accept_encoding = request.headers.get("accept-encoding", "")
    static_file, gz_file, br_file = await asyncio.to_thread(
        _resolve_static, static_file_path
    )
    if static_file:
        # The tools page changes often and must never be served stale by
        # browser/CDN caches (a cached pre-fix HTML kept the download
        # button dead on phones) — always revalidate it.
        extra = {"Cache-Control": "no-store"} if full_path.startswith("telegram-tools/") else None
        # Negotiate over only the siblings that exist, so a client asking for
        # br with no .br on disk still gets gzip instead of the raw asset.
        # Preference order is br (2.55MB) before gzip (3.65MB) for the player.
        available = [c for c, f in (("br", br_file), ("gzip", gz_file)) if f]
        chosen = pick_content_encoding(accept_encoding, available)
        if chosen == "br":
            return _encoded_response(static_file, br_file, "br", extra)
        if chosen == "gzip":
            return _encoded_response(static_file, gz_file, "gzip", extra)
        return FileResponse(static_file, headers=extra)

    if await asyncio.to_thread(_spa_index_exists):
        return FileResponse("app/static/index.html", headers=NO_CACHE_HEADERS)

    return JSONResponse(status_code=404, content={"detail": "Not found"})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=settings.server_host,
        port=settings.server_port,
        reload=True,
    )
