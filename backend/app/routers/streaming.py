"""
Streaming API endpoints for media playback.
"""

import asyncio
import json
import shutil
import logging
import time
from types import SimpleNamespace

import filetype
from fastapi import APIRouter, Depends, HTTPException, Request, Response, Query
from fastapi.responses import StreamingResponse, HTMLResponse, FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from ..database import get_db
from ..models import File, User, WatchProgress
from ..http_headers import content_disposition
from ..http_headers import parse_byte_range as parse_range_header
from ..telegram_errors import is_auth_bytes_invalid
from ..auth import (
    get_current_user,
    get_current_user_opt,
    verify_token,
    verify_token_payload,
)

from ..telegram import get_message_from_channel, tg_client, clients
from ..streaming import (
    stream_file as stream_file_chunks,
    prefetch_first_batch_safe,
    prefetch_by_ids,
    warm_file_cache_background,
    _cache_manager,
    _disk_cache,
    _forward_streams,
    _dc_disk_size,
    get_client_pool,
    _hedge_stats,
)
from ..config import get_settings
from ..admission import AdmissionFull, AdmissionTimeout, AdmissionToken, admission_client
from ..rate_limit import limiter
from ..utils import bearer_token_matches, spawn_background

logger = logging.getLogger(__name__)
settings = get_settings()

router = APIRouter(prefix="/stream", tags=["Streaming"])

_THUMB_NOT_FOUND_IN_MESSAGE = "Thumbnail not found in message"
_DEFAULT_IMAGE_MIME = "image/jpeg"

# Every 8 MiB playback range used to pay a JWT decode + remote Postgres SELECT
# before the first byte moved. A short TTL cache of the few immutable fields
# the stream path needs removes that round-trip from seeks and multi-range
# playback. Ownership is checked before caching, and entries expire quickly.
_FILE_ROW_TTL_S = 60.0
_FILE_ROW_MAX = 256
_file_row_cache: dict[tuple[int, int], tuple[float, object]] = {}


def _file_row_get(user_id: int, file_id: int):
    entry = _file_row_cache.get((user_id, file_id))
    if entry is None:
        return None
    cached_at, row = entry
    if time.monotonic() - cached_at > _FILE_ROW_TTL_S:
        _file_row_cache.pop((user_id, file_id), None)
        return None
    return row


def _head_range(range_header: str | None, file_size: int):
    """Resolve a HEAD request's Range to (status, length, content_range|None).

    Returns a 416 ``Response`` for an unsatisfiable/invalid single range.
    Multipart ranges are treated as "no Range" (full object), matching the
    GET routes: RFC 9110 lets a server decline multipart and serve 200.
    HEAD must mirror GET headers, so a ranged HEAD answers 206 with the
    partial Content-Length instead of the full-object 200 some players
    then mis-probe.
    """
    file_size = file_size or 0
    if not range_header or "," in range_header:
        return (200, file_size, None)
    parsed = parse_range_header(range_header, file_size)
    if parsed is None:
        return Response(
            status_code=416,
            content="416: Range not satisfiable",
            headers={"Content-Range": f"bytes */{file_size}"},
        )
    from_bytes, until_bytes = parsed
    return (
        206,
        until_bytes - from_bytes + 1,
        f"bytes {from_bytes}-{until_bytes}/{file_size}",
    )


def _file_row_put(user_id: int, file_id: int, row) -> None:
    if len(_file_row_cache) >= _FILE_ROW_MAX:
        # Drop the oldest ~10% in one pass; no need for a perfect LRU here.
        for key, _ in sorted(_file_row_cache.items(), key=lambda kv: kv[1][0])[
            : max(1, _FILE_ROW_MAX // 10)
        ]:
            _file_row_cache.pop(key, None)
    _file_row_cache[(user_id, file_id)] = (time.monotonic(), row)


async def _user_from_download_token(request: Request, file_id: int, db: AsyncSession):
    """Resolve a user from a ``?token=`` download JWT, enforcing the token's
    file_id binding. Every token must carry a ``file_id`` claim; tokens bound
    to a different file are rejected with 403 (this includes the grab/bot
    flow links, which mint file-bound tokens via create_download_token)."""
    token = request.query_params.get("token")
    if not token:
        return None
    payload = verify_token_payload(token, token_type="download")
    if not payload:
        return None
    claimed = payload.get("file_id")
    if claimed is None:
        raise HTTPException(status_code=403, detail="Token not valid for this file")
    try:
        if int(claimed) != file_id:
            raise HTTPException(status_code=403, detail="Token not valid for this file")
    except (TypeError, ValueError):
        raise HTTPException(status_code=403, detail="Token not valid for this file")
    sub = payload.get("sub")
    if sub is None:
        return None
    try:
        tid = int(sub)
    except (TypeError, ValueError):
        return None
    token_version = payload.get("ver")
    result = await db.execute(select(User).where(User.telegram_id == tid))
    user = result.scalar_one_or_none()
    if user and (token_version or 0) >= user.auth_version:
        return user
    return None


@router.get("/debug")
@limiter.limit("10/minute")
async def streaming_debug(request: Request):
    # Allow the debug bearer token (DEBUG_PASSWORD) or a valid admin JWT.
    auth = request.headers.get("Authorization", "")
    if not bearer_token_matches(auth, settings.debug_password):
        try:
            token = auth.replace("Bearer ", "") if auth.startswith("Bearer ") else ""
            tid = verify_token(token) if token else None
            if not tid:
                raise HTTPException(status_code=401, detail="Invalid or expired token")
            from ..database import async_session
            from ..models import User
            from sqlalchemy import select

            async with async_session() as db:
                r = await db.execute(select(User).where(User.telegram_id == tid))
                user = r.scalar_one_or_none()
            if not user or not user.is_admin:
                raise HTTPException(status_code=403, detail="Admin access required")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid or expired token")

    try:
        cache_info = _cache_manager.info
        per_video = _cache_manager.per_video

        disk_bytes = await asyncio.to_thread(_dc_disk_size)
        disk_mb = round(disk_bytes / 1024 / 1024, 1)

        bots = []
        pool_rows = {}
        try:
            pool_rows = {r["index"]: r for r in get_client_pool().snapshot()}
        except Exception:
            pool_rows = {}
        for i, c in enumerate(clients):
            row = {
                "index": i,
                "label": "Main" if i == 0 else f"Helper {i}",
                "connected": c.is_connected,
            }
            pr = pool_rows.get(i)
            if pr:
                row["mbps"] = pr.get("mbps", 0.0)
                row["rtt_ms"] = pr.get("rtt_ms", 0.0)
                row["success_rate"] = pr.get("success_rate", 50.0)
                row["active"] = pr.get("active", 0)
                row["dc_warm"] = pr.get("dc_warm", [])
            bots.append(row)

        forward_info = []
        for key in list(_forward_streams.keys()):
            info = _forward_streams.get(key)
            if not info:
                continue
            futures = info.get("results", {})
            done = sum(1 for f in list(futures.values()) if f.done())
            total = info.get("total_chunks", 0)
            forward_info.append(
                {
                    "message_id": key[1],
                    "done_futures": done,
                    "total_futures": len(futures),
                    "total_chunks": total,
                }
            )

        return {
            "cache": {
                "ram_chunks": cache_info["chunks"],
                "ram_mb": cache_info["size_mb"],
                "hits": cache_info["hits"],
                "misses": cache_info["misses"],
                "evictions": cache_info["evictions"],
                "hit_rate_pct": round(
                    cache_info["hits"]
                    / (cache_info["hits"] + cache_info["misses"])
                    * 100,
                    1,
                )
                if (cache_info["hits"] + cache_info["misses"]) > 0
                else 0,
                "per_video": per_video,
            },
            "disk_cache_mb": disk_mb,
            "bots": bots,
            "hedge": dict(_hedge_stats),
            "active_streams": forward_info,
            "active_stream_count": len(forward_info),
        }
    except Exception as e:
        logger.exception("Failed to build debug response")
        raise HTTPException(status_code=500, detail=str(e))


PARALLEL_DOWNLOAD_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:system-ui,-apple-system,sans-serif;background:#0a0a0a;color:#e0e0e0;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
.card{background:#141414;border:1px solid #222;border-radius:16px;padding:32px;max-width:480px;width:100%}
.logo{display:flex;align-items:center;gap:10px;margin-bottom:20px}
.logo span{font-size:1.2rem;font-weight:600;background:linear-gradient(135deg,#6366f1,#a855f7,#ec4899);-webkit-background-clip:text;-webkit-text-fill-color:transparent}
.file-info{color:#888;font-size:.85rem;margin-bottom:24px;word-break:break-all}
.btn{width:100%;padding:12px;border:none;border-radius:12px;font-size:1rem;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;transition:opacity .2s;margin-bottom:10px;background:linear-gradient(135deg,#6366f1,#a855f7,#ec4899);color:#fff}
.btn:disabled{opacity:.5;cursor:default}
.btn-outline{width:100%;padding:10px;border:1px solid #333;border-radius:12px;font-size:.9rem;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;background:transparent;color:#888;transition:all .2s}
.btn-outline:hover{background:#1a1a1a;color:#ccc}
.spinner{width:20px;height:20px;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:spin .6s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.bar-wrap{background:#222;border-radius:8px;height:8px;margin:16px 0 8px;overflow:hidden}
.bar-fill{height:100%;border-radius:8px;background:linear-gradient(90deg,#6366f1,#a855f7,#ec4899);transition:width .3s ease}
.stats{display:flex;justify-content:space-between;font-size:.85rem;color:#888}
.chunk-grid{display:grid;grid-template-columns:repeat(8,1fr);gap:4px;margin-top:12px}
.chunk{aspect-ratio:1;background:#1a1a1a;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:.6rem;color:#555;transition:all .3s}
.chunk.done{background:#1a3a1a;color:#4caf50}
#error{color:#f55;font-size:.85rem;margin-top:12px;display:none}
</style></head><body>
<div class="card">
<div class="logo"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="url(#g)" stroke-width="2"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#6366f1"/><stop offset="100%" stop-color="#ec4899"/></linearGradient></defs><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><span>Download</span></div>
<p class="file-info" id="fileInfo">Loading...</p>
<button class="btn" id="dlBtn"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Start Download</button>
<button class="btn-outline" id="directDlBtn">Download directly</button>
<div id="progress" style="display:none"><div class="bar-wrap"><div class="bar-fill" id="bar"></div></div><div class="stats"><span id="speed">0 MB/s</span><span id="pct">0%</span></div><div class="chunk-grid" id="chunkGrid"></div></div>
<div id="error"></div>
</div>
<script>
const C=4,S=5*1024*1024,R=3,L=200*1024*1024;
const $=id=>document.getElementById(id);
const nm=(cd,fb)=>{const m=/filename\*=utf-8''([^;]+)/.exec(cd||'');return m?decodeURIComponent(m[1]):fb};
function init(){const q=new URLSearchParams(location.search),id=q.get('id'),token=q.get('token'),hash=q.get('hash');if(!id&&!hash){$('fileInfo').textContent='Missing id or hash';return}
const base=hash?'/api/stream/s/'+encodeURIComponent(hash):'/api/stream/'+id+(token?'?token='+encodeURIComponent(token):'');$('fileInfo').textContent=hash?'Hash: '+hash:'ID: '+id;const direct=base+(base.indexOf('?')>=0?'&':'?')+'download=1';$('dlBtn').onclick=()=>start(base,hash||id);$('directDlBtn').onclick=()=>{location.href=direct}}
async function start(url,fb){const prog=$('progress'),btn=$('dlBtn'),grid=$('chunkGrid');prog.style.display='block';btn.disabled=true;btn.innerHTML='<div class="spinner"></div>';$('error').style.display='none';let chunks=[];const bufs=[]
try{const head=await fetch(url,{method:'HEAD'});if(!head.ok)throw new Error('HTTP '+head.status);const size=parseInt(head.headers.get('content-length')||'0');if(!size)throw new Error('No content-length');
if(size>L){location.href=url+(url.indexOf('?')>=0?'&':'?')+'download=1';return}
const count=Math.ceil(size/S);grid.innerHTML='';for(let c=0;c<count;c++){const d=document.createElement('div');d.className='chunk';d.textContent=c+1;grid.appendChild(d);chunks.push(d)}
const t0=Date.now();let got=0;setInterval(()=>{const s=Date.now()-t0;if(s>0){const k=got*1e3/s;$('speed').textContent=(k>=1e6?(k/1e6).toFixed(1)+' MB/s':(k/1e3).toFixed(1)+' KB/s')}},200)
const fetchChunk=async chunk=>{for(let n=0;n<R&&!chunk.done;n++)try{const r=await fetch(url,{headers:{Range:'bytes='+chunk.start+'-'+chunk.end}});if(r.status!==206){if(r.status===416)break;continue}const m=/^bytes (\d+)-(\d+)\/\d+/.exec(r.headers.get('content-range')||'');if(!m||+m[1]!==chunk.start)continue;const buf=await r.arrayBuffer();got+=buf.byteLength;bufs[chunk.start/S|0]=buf;chunks[chunk.start/S|0].classList.add('done');$('pct').textContent=Math.round(got/size*100)+'%';chunk.done=true;return}catch{}}
const ranges=[];for(let t=0;t<count;t++)ranges.push({start:t*S,end:Math.min(t*S+S-1,size-1)});for(let i=0;i<ranges.length;i+=C)await Promise.all(ranges.slice(i,i+C).map(fetchChunk))
if(got>=size){$('bar').style.width='100%';$('pct').textContent='100%';const u=URL.createObjectURL(new Blob(bufs,{type:head.headers.get('content-type')||'application/octet-stream'}));const a=document.createElement('a');a.href=u;a.download=nm(head.headers.get('content-disposition'),'download_'+(fb||'file'));document.body.appendChild(a);a.click();a.remove();btn.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M22 12A10 10 0 1 1 12 2a10 10 0 0 1 10 10z"/><polyline points="16 12 12 8 8 12"/><line x1="12" y1="16" x2="12" y2="8"/></svg> Download Complete'}
else{btn.disabled=false;btn.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Retry';$('error').textContent='Incomplete: '+Math.round(got/size*100)+'% downloaded. Click retry.';$('error').style.display='block'}
}catch(e){btn.disabled=false;btn.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Retry';$('error').textContent='Error: '+e.message;$('error').style.display='block'}}
document.addEventListener('DOMContentLoaded',init);
</script></body></html>"""


@router.get("/dl", include_in_schema=False)
async def parallel_download_page(
    id: int = Query(None),
    hash: str = Query(None),
    token: str = Query(None),
):
    """Serve parallel chunk-download HTML page.
    Use ?id=FILE_ID&token=TOKEN for auth, or ?hash=PUBLIC_HASH for public files.
    """
    return FileResponse(
        "app/static/file-download.html",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@router.head("/{file_id}")
async def stream_file_head(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_current_user_opt),
):
    """HEAD variant of stream_file.

    Required by movi-player (and browser <video> probing): the player resolves
    the total file size with a HEAD request before issuing ranged GETs. Without
    this the route only answers GET and HEAD returns 405, which makes the player
    give up with a blank screen.
    """
    if not current_user:
        current_user = await _user_from_download_token(request, file_id, db)
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    # Player resolves size via HEAD right before it starts playback — use this
    # moment to warm the chunk cache so the first GET serves from cache.
    try:
        spawn_background(
            prefetch_by_ids(
                get_settings().telegram_storage_channel_id, file.channel_message_id
            )
        )
    except Exception:
        pass  # best-effort

    mime_type = file.mime_type or "application/octet-stream"
    disposition = (
        "inline"
        if ("video/" in mime_type or "audio/" in mime_type or "image/" in mime_type)
        else "attachment"
    )
    _head_result = _head_range(request.headers.get("range"), file.file_size)
    if isinstance(_head_result, Response):
        return _head_result
    head_status, head_length, head_range = _head_result
    headers = {
        "Content-Type": mime_type,
        "Content-Disposition": content_disposition(disposition, file.file_name),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=300",
        "Content-Length": str(head_length),
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
    }
    if head_range is not None:
        headers["Content-Range"] = head_range
    return Response(status_code=head_status, content=b"", headers=headers)


@router.post("/{file_id}/warm")
async def warm_file(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_current_user_opt),
):
    """Best-effort pre-roll of a film's first/last chunks.

    Called on hover/click so the ~1 s Telegram fetch happens before play.
    Returns immediately; the fetch runs in the background and is deduped.
    """
    if not current_user:
        current_user = await _user_from_download_token(request, file_id, db)
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    warming = bool(file.file_type == "video" and file.channel_message_id)
    if warming:
        # "Continue watching" opens mid-file, so warm the saved position
        # instead of byte 0. Only trust a real, non-trivial position.
        resume_start = None
        if file.file_size and file.file_size > 0:
            try:
                wp = (
                    await db.execute(
                        select(WatchProgress).where(
                            WatchProgress.user_id == current_user.id,
                            WatchProgress.file_id == file.id,
                        )
                    )
                ).scalar_one_or_none()
            except Exception:
                wp = None
            if (
                wp
                and wp.position
                and wp.duration
                and wp.duration > 0
                and wp.position > 5
                and wp.position < wp.duration - 30
            ):
                resume_start = int(file.file_size * (wp.position / wp.duration))
        warm_file_cache_background(
            settings.telegram_storage_channel_id,
            file.channel_message_id,
            file.file_size,
            resume_start=resume_start,
        )
    return {"file_id": file_id, "warming": warming}


async def _chunk_cached(channel_message_id, from_bytes: int) -> bool:
    """True when the first chunk of this range is already on disk — a pure
    disk hit never touches Telegram, so it must not queue for a cold slot."""
    try:
        return await asyncio.to_thread(
            _disk_cache.contains,
            settings.telegram_storage_channel_id,
            channel_message_id,
            from_bytes // 1048576,
        )
    except Exception:
        return False


async def _admission_gate(key: str, bypass: bool = False):
    """Hold-wait for a distinct-file stream slot *before* any response
    headers are sent, so a full queue yields a clean retryable 503 (with
    Retry-After) instead of a stall mid-response. The caller owns the
    returned token and must release it when its streamer finishes.
    Same-file requests join the active slot immediately (shared), and
    disk-cached first chunks bypass entirely (``bypass=True``)."""
    if bypass:
        return AdmissionToken(None, key)
    try:
        return await admission_client.acquire(key)
    except AdmissionTimeout as e:
        raise HTTPException(
            status_code=503,
            detail={
                "error": "queue_timeout",
                "message": "Server busy — too many concurrent streams. Please retry.",
                "waiting": e.position,
                "retry_after_s": 5,
            },
            headers={"Retry-After": "5"},
        ) from e
    except AdmissionFull as e:
        raise HTTPException(
            status_code=503,
            detail={
                "error": "queue_full",
                "message": "Server busy — too many concurrent streams. Please retry.",
                "waiting": e.waiting,
                "retry_after_s": 5,
            },
            headers={"Retry-After": "5"},
        ) from e


@router.get("/{file_id}/queue-position")
async def queue_position(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_current_user_opt),
):
    """Display polling for the admission queue: {state, position, waiting}.
    ``state`` is active (streaming now), waiting (position = line place,
    or would-be place if joining now), idle (a slot is free), or unknown
    (sidecar unreachable — just start playback)."""
    if not current_user:
        current_user = await _user_from_download_token(request, file_id, db)
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    file = _file_row_get(current_user.id, file_id)
    if file is None:
        result = await db.execute(
            select(File).where(File.id == file_id, File.user_id == current_user.id)
        )
        row = result.scalar_one_or_none()
        if not row:
            raise HTTPException(status_code=404, detail="File not found")
        file = SimpleNamespace(
            file_size=row.file_size,
            mime_type=row.mime_type,
            channel_message_id=row.channel_message_id,
            file_name=row.file_name,
        )
        _file_row_put(current_user.id, file_id, file)
    return await admission_client.position_for(f"msg:{file.channel_message_id}")


@router.get("/{file_id}")
async def stream_file(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_current_user_opt),
    download: int = Query(0, description="Set to 1 to force download"),
):
    """Stream file from Telegram with range request support for seeking."""
    # Fall back to download token if not authenticated normally
    if not current_user:
        current_user = await _user_from_download_token(request, file_id, db)
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    # Get file from database (memoised: every range hits this path)
    file = _file_row_get(current_user.id, file_id)
    if file is None:
        result = await db.execute(
            select(File).where(File.id == file_id, File.user_id == current_user.id)
        )
        row = result.scalar_one_or_none()

        if not row:
            raise HTTPException(status_code=404, detail="File not found")
        file = SimpleNamespace(
            file_size=row.file_size,
            mime_type=row.mime_type,
            channel_message_id=row.channel_message_id,
            file_name=row.file_name,
        )
        _file_row_put(current_user.id, file_id, file)

    file_size = file.file_size

    # Parse range header
    range_header = request.headers.get("range")
    parsed = parse_range_header(range_header, file_size)

    # Validate range
    if parsed is None:
        # Multipart ranges (bytes=a-b,c-d) aren't supported; per RFC 9110 a
        # server may ignore Range entirely, so serve the full object (200)
        # instead of failing a valid-but-multipart request with 416 (which
        # players treat as a fatal error, not "range unsupported").
        if range_header and "," in range_header:
            parsed = (0, -1) if not file_size else (0, file_size - 1)
            range_header = None
        else:
            return Response(
                status_code=416,
                content="416: Range not satisfiable",
                headers={"Content-Range": f"bytes */{file_size}"},
            )
    from_bytes, until_bytes = parsed

    if until_bytes == -1:
        # Zero-byte file: satisfy a plain GET with an empty 200 body; a Range
        # on a zero-byte file can't be satisfied per RFC 7233 → 416.
        if range_header:
            # Prefer staying consistent — send the 206 empty body variant when
            # range is satisfiable, otherwise 416. Empty body → 206/200 equally
            # fine; use 416 to match the RFC.
            return Response(
                status_code=416,
                content="416: Range not satisfiable",
                headers={"Content-Range": "bytes */0"},
            )
        headers = {
            "Content-Type": file.mime_type or "application/octet-stream",
            "Content-Disposition": "attachment" if download else "inline",
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store" if download else "private, max-age=300",
            "Content-Length": "0",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
        }
        return Response(status_code=200, content=b"", headers=headers)

    # Validate range
    if (until_bytes > file_size) or (from_bytes < 0) or (from_bytes > until_bytes):
        return Response(
            status_code=416,
            content="416: Range not satisfiable",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    # Get message from channel
    message = await get_message_from_channel(file.channel_message_id)
    if not message:
        raise HTTPException(status_code=404, detail="Message not found in channel")

    # Admission gate before warming anything: queued viewers must not add
    # cold-fetch pressure while they wait their turn.
    admission_token = await _admission_gate(
        f"msg:{file.channel_message_id}",
        bypass=await _chunk_cached(file.channel_message_id, from_bytes),
    )

    # Pre-fetch first batch to reduce load time
    spawn_background(prefetch_first_batch_safe(tg_client, message, from_bytes))

    async def file_streamer():
        """Generator that streams file chunks from Telegram MTProto."""
        try:
            async for chunk in stream_file_chunks(
                tg_client,
                message,
                from_bytes,
                until_bytes,
                request=request,
                disable_prefetch=bool(download),
            ):
                yield chunk
        except asyncio.TimeoutError:
            logger.warning("Stream aborted (chunk unrecoverable) for file %d", file_id)
            # A download range is chunked and the page resumes from the last
            # byte it received, so end the body normally. Playback keeps
            # raising so the player sees a real error and can recover.
            if download:
                return
            raise
        except Exception as e:
            logger.error("Stream failed for file %d: %s", file_id, e)
            if download:
                return
            raise
        finally:
            admission_token.release()

    # Determine content disposition
    mime_type = file.mime_type or "application/octet-stream"
    # SVG is excluded from inline serving: it can carry scripts, so a shared
    # link would execute in our origin (stored XSS). Force download instead.
    disposition = (
        "attachment"
        if download
        else (
            "inline"
            if (
                "video/" in mime_type
                or "audio/" in mime_type
                or ("image/" in mime_type and "svg" not in mime_type)
            )
            else "attachment"
        )
    )

    content_length = until_bytes - from_bytes + 1
    headers = {
        "Content-Type": mime_type,
        "Content-Disposition": content_disposition(disposition, file.file_name),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store" if download else "private, max-age=300",
        "Content-Length": str(content_length),
        "X-Accel-Buffering": "no",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
    }
    if range_header:
        headers["Content-Range"] = f"bytes {from_bytes}-{until_bytes}/{file_size}"

    # Parallel download ranges are streamed chunked (no Content-Length). If a
    # Telegram chunk proves unrecoverable the generator ends the body cleanly
    # and the page resumes from the bytes it received. Promising a length and
    # then closing early is exactly what Cloudflare reports as an invalid or
    # incomplete origin response. Direct full-file downloads keep the length.
    if download and range_header:
        headers.pop("Content-Length", None)

    return StreamingResponse(
        file_streamer(),
        status_code=206 if range_header else 200,
        media_type=mime_type,
        headers=headers,
    )


async def _download_thumb(msg, thumb_obj):
    """Download thumbnail; on AUTH_BYTES_INVALID retry with fresh message."""
    try:
        return await tg_client.download_media(thumb_obj.file_id, in_memory=True)
    except Exception as e:
        if not is_auth_bytes_invalid(e):
            raise
        # stale file reference — re-fetch bypassing cache
        refreshed = await tg_client.get_messages(msg.chat.id, msg.id)
        if not refreshed:
            raise
        rt = None
        if refreshed.video and refreshed.video.thumbs:
            rt = refreshed.video.thumbs[0]
        elif refreshed.document and refreshed.document.thumbs:
            rt = refreshed.document.thumbs[0]
        elif refreshed.audio and refreshed.audio.thumbs:
            rt = refreshed.audio.thumbs[0]
        elif refreshed.photo:
            rt = refreshed.photo
        if not rt:
            raise
        return await tg_client.download_media(rt.file_id, in_memory=True)


async def _load_thumbnail_bytes(file: File, db: AsyncSession) -> bytes:
    """Return the cached thumbnail, or fetch + cache it from Telegram.

    Shared by the authenticated thumbnail route and the public poster route so
    both paths behave identically (and only one Telegram download is paid for
    a file that is popular on both).
    """
    if file.thumbnail_data:
        return file.thumbnail_data

    # NOTE: no early 404 when thumbnail_file_id is unset — bulk-added files
    # often have none stored even though the Telegram message itself carries
    # video thumbs. Fall through to the message lookup below and only 404
    # when neither source yields an image.
    try:
        # Get the message and download thumbnail
        message = await get_message_from_channel(file.channel_message_id)
        if not message:
            raise HTTPException(status_code=404, detail="Message not found")

        # Extract thumbnail object
        thumbnail = None
        if message.video and message.video.thumbs:
            thumbnail = message.video.thumbs[0]
        elif message.document and message.document.thumbs:
            thumbnail = message.document.thumbs[0]
        elif message.audio and message.audio.thumbs:
            thumbnail = message.audio.thumbs[0]
        elif message.photo:
            thumbnail = message.photo

        if not thumbnail:
            if not file.thumbnail_file_id:
                raise HTTPException(
                    status_code=404, detail=_THUMB_NOT_FOUND_IN_MESSAGE
                )
            try:
                thumb_bytes = await tg_client.download_media(
                    file.thumbnail_file_id, in_memory=True
                )
                data = (
                    bytes(thumb_bytes.getbuffer())
                    if hasattr(thumb_bytes, "getbuffer")
                    else thumb_bytes
                )
            except Exception:
                raise HTTPException(
                    status_code=404, detail=_THUMB_NOT_FOUND_IN_MESSAGE
                )
        else:
            thumb_bytes = await _download_thumb(message, thumbnail)
            if thumb_bytes is None:
                raise HTTPException(
                    status_code=404, detail=_THUMB_NOT_FOUND_IN_MESSAGE
                )
            data = (
                thumb_bytes.getvalue()
                if hasattr(thumb_bytes, "getvalue")
                else bytes(thumb_bytes)
            )

        # Cache for future requests. Also backfill thumbnail_file_id from the
        # message thumb we just used, so services.add_urls_to_file starts
        # advertising thumbnail_url (and web/public poster paths work) for
        # files that were bulk-added without one.
        file.thumbnail_data = data
        if thumbnail is not None:
            thumb_fid = getattr(thumbnail, "file_id", None)
            if thumb_fid and not file.thumbnail_file_id:
                file.thumbnail_file_id = thumb_fid
        await db.commit()
        return data
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Thumbnail error for file %s: %s", file.id, e)
        raise HTTPException(status_code=500, detail="Failed to get thumbnail")


@router.get("/{file_id}/thumbnail", responses={404: {"description": "Thumbnail not found"}})
async def get_thumbnail(
    request: Request,
    file_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get file thumbnail with caching.

    Thumbnails are immutable per file id, so the response carries a long
    private cache policy + ETag — browsers revalidate with a 304 instead of
    re-downloading every image on every browse (the SPA fetches thumbnails
    through an authorized fetch, which the HTTP cache honors)."""
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )
    file = result.scalar_one_or_none()

    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    _thumb_headers = {
        "Cache-Control": "private, max-age=604800",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
        "ETag": f'"thumb-{file_id}"',
    }
    if request.headers.get("if-none-match") == _thumb_headers["ETag"]:
        return Response(status_code=304, headers=_thumb_headers)

    data = await _load_thumbnail_bytes(file, db)
    mime = _detect_image_mime(data)
    return Response(content=data, media_type=mime, headers=_thumb_headers)


@router.get("/s/{public_hash}/poster", responses={404: {"description": "Poster not found"}})
# Demo-friendly: a whole class/household can land on one NAT IP, and each
# page load fetches the still once. Still bounded, just no longer aimed at a
# single viewer.
@limiter.limit("1200/minute")
async def public_poster(
    request: Request,
    public_hash: str,
    db: AsyncSession = Depends(get_db),
):
    """Thumbnail/poster for a public share link (no auth).

    The hash is the same bearer secret that already grants streaming, so this
    exposes no additional content. Cached publicly because the URL is immutable.
    """
    result = await db.execute(select(File).where(File.public_hash == public_hash))
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found or link revoked")

    headers = {
        "Cache-Control": "public, max-age=604800",
        "Access-Control-Allow-Origin": "*",
        "ETag": f'"poster-{public_hash}"',
    }
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)

    data = await _load_thumbnail_bytes(file, db)
    return Response(content=data, media_type=_detect_image_mime(data), headers=headers)


@router.get("/s/{public_hash}/info")
@limiter.limit("1200/minute")
async def public_file_info(
    request: Request,
    public_hash: str,
    db: AsyncSession = Depends(get_db),
):
    """Public metadata for the share landing page (no auth)."""
    result = await db.execute(select(File).where(File.public_hash == public_hash))
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found or link revoked")

    has_poster = bool(file.thumbnail_data or file.thumbnail_file_id)
    return {
        "file_name": file.file_name,
        "file_size": file.file_size,
        "mime_type": file.mime_type,
        "file_type": file.file_type,
        "duration": file.duration,
        "width": file.width,
        "height": file.height,
        "created_at": file.created_at.isoformat() if file.created_at else None,
        "has_poster": has_poster,
        "poster_url": f"/api/stream/s/{public_hash}/poster" if has_poster else None,
        "stream_url": f"/api/stream/s/{public_hash}",
        "watch_url": f"/w/{public_hash}",
    }


def _detect_image_mime(data: bytes) -> str:
    """Detect image MIME type from magic bytes.

    filetype (https://github.com/h2non/filetype.py) knows 100+ formats and,
    unlike the old hand-rolled sniffer, correctly labels AVIF/HEIC/TIFF
    thumbnails instead of falling back to JPEG.
    """
    if not data:
        return _DEFAULT_IMAGE_MIME
    kind = filetype.guess(data)
    if kind is None or not kind.mime.startswith("image/"):
        return _DEFAULT_IMAGE_MIME
    return kind.mime


@router.get("/s/{public_hash}/queue-position")
async def public_queue_position(
    public_hash: str,
    db: AsyncSession = Depends(get_db),
):
    """Queue-position display for the public watch page (see the authed
    ``/{file_id}/queue-position`` for the state semantics)."""
    result = await db.execute(select(File).where(File.public_hash == public_hash))
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found or link revoked")
    return await admission_client.position_for(f"msg:{file.channel_message_id}")


@router.head("/s/{public_hash}")
@limiter.limit("6000/minute")
async def stream_public_file_head(
    public_hash: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """HEAD variant of the public stream.

    movi-player (and browser <video>) resolves the total size with a HEAD
    before ranged GETs. Without it the player retries the 405 and gives up with
    a blank screen. Mirrors the authenticated HEAD's warm-on-probe behaviour.
    """
    result = await db.execute(select(File).where(File.public_hash == public_hash))
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found or link revoked")

    try:
        spawn_background(
            prefetch_by_ids(settings.telegram_storage_channel_id, file.channel_message_id)
        )
    except Exception:
        pass  # best-effort

    mime_type = file.mime_type or "application/octet-stream"
    disposition = (
        "inline"
        if ("video/" in mime_type or "audio/" in mime_type or "image/" in mime_type)
        else "attachment"
    )
    _head_result = _head_range(request.headers.get("range"), file.file_size)
    if isinstance(_head_result, Response):
        return _head_result
    head_status, head_length, head_range = _head_result
    headers = {
        "Content-Type": mime_type,
        "Content-Disposition": content_disposition(disposition, file.file_name),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=300",
        "Content-Length": str(head_length),
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
    }
    if head_range is not None:
        headers["Content-Range"] = head_range
    return Response(status_code=head_status, content=b"", headers=headers)


@router.get("/s/{public_hash}")
# A 2 GB film at 8 MiB ranges is ~256 requests; demo viewers often share one
# NAT IP, so 600/min would 429 a handful of simultaneous plays (and VLC seeks).
# 6000/min (~23 full plays per IP per minute) stays bounded without throttling
# a demo audience.
@limiter.limit("6000/minute")
async def stream_public_file(
    public_hash: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    download: int = Query(0, description="Set to 1 to force download"),
):
    """Stream file via public link (no auth required)."""
    # Get file by hash
    result = await db.execute(select(File).where(File.public_hash == public_hash))
    file = result.scalar_one_or_none()

    if not file:
        raise HTTPException(status_code=404, detail="File not found or link revoked")

    file_size = file.file_size

    # Parse range header
    range_header = request.headers.get("range")
    parsed = parse_range_header(range_header, file_size)

    # Validate range
    if parsed is None:
        # Multipart: ignore Range and serve the full object (200) per
        # RFC 9110 instead of 416-ing a valid request; single invalid /
        # unsatisfiable ranges still get 416.
        if range_header and "," in range_header:
            parsed = (0, -1) if not file_size else (0, file_size - 1)
            range_header = None
        else:
            return Response(
                status_code=416,
                content="416: Range not satisfiable",
                headers={"Content-Range": f"bytes */{file_size}"},
            )
    from_bytes, until_bytes = parsed

    if until_bytes == -1:
        # Zero-byte file: satisfy a plain GET with an empty 200 body; a Range
        # on a zero-byte file can't be satisfied per RFC 7233 → 416.
        if range_header:
            return Response(
                status_code=416,
                content="416: Range not satisfiable",
                headers={"Content-Range": "bytes */0"},
            )
        headers = {
            "Content-Type": file.mime_type or "application/octet-stream",
            "Content-Disposition": "attachment" if download else "inline",
            "Accept-Ranges": "bytes",
            "Cache-Control": "public, max-age=86400",
            "Content-Length": "0",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
        }
        return Response(status_code=200, content=b"", headers=headers)

    if (until_bytes > file_size) or (from_bytes < 0) or (from_bytes > until_bytes):
        return Response(
            status_code=416,
            content="416: Range not satisfiable",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    # Get message from channel
    message = await get_message_from_channel(file.channel_message_id)
    if not message:
        raise HTTPException(status_code=404, detail="Message not found in channel")

    # Admission gate before warming anything: queued viewers must not add
    # cold-fetch pressure while they wait their turn.
    admission_token = await _admission_gate(
        f"msg:{file.channel_message_id}",
        bypass=await _chunk_cached(file.channel_message_id, from_bytes),
    )

    # Pre-fetch first batch to reduce load time
    spawn_background(prefetch_first_batch_safe(tg_client, message, from_bytes))

    async def file_streamer():
        """Generator that streams file chunks from Telegram MTProto."""
        try:
            async for chunk in stream_file_chunks(
                tg_client,
                message,
                from_bytes,
                until_bytes,
                request=request,
                disable_prefetch=bool(download),
            ):
                yield chunk
        except asyncio.TimeoutError:
            logger.warning(
                "Public stream timed out after 300s for hash %s", public_hash
            )
            if download:
                return
            raise
        except Exception as e:
            logger.error("Public stream failed for hash %s: %s", public_hash, e)
            if download:
                return
            raise
        finally:
            admission_token.release()

    # Determine content disposition
    mime_type = file.mime_type or "application/octet-stream"
    # SVG is excluded from inline serving: it can carry scripts, so a shared
    # link would execute in our origin (stored XSS). Force download instead.
    disposition = (
        "attachment"
        if download
        else (
            "inline"
            if (
                "video/" in mime_type
                or "audio/" in mime_type
                or ("image/" in mime_type and "svg" not in mime_type)
            )
            else "attachment"
        )
    )

    content_length = until_bytes - from_bytes + 1
    headers = {
        "Content-Type": mime_type,
        "Content-Disposition": content_disposition(disposition, file.file_name),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
        "Content-Length": str(content_length),
        "X-Accel-Buffering": "no",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
    }
    if range_header:
        headers["Content-Range"] = f"bytes {from_bytes}-{until_bytes}/{file_size}"

    # Same contract as the authenticated route: chunked download ranges. A
    # short body ends cleanly and the page resumes from what it received,
    # rather than the origin closing a Content-Length-promised response early.
    if download and range_header:
        headers.pop("Content-Length", None)

    return StreamingResponse(
        file_streamer(),
        status_code=206 if range_header else 200,
        media_type=mime_type,
        headers=headers,
    )


async def _probe_cast_streams(message, file_size: int, request: Request):
    """Best-effort ffprobe of the Telegram file (header only) to learn audio-track
    count, whether text subtitles exist, and duration. Returns None if ffprobe is
    unavailable or fails. Used by stream_for_cast to avoid remux failures."""
    if shutil.which("ffprobe") is None:
        return None
    try:
        # stderr is discarded, not piped: nothing reads it, and a chatty
        # ffprobe would otherwise fill the 64 KB pipe buffer and stall.
        proc = await asyncio.create_subprocess_exec(
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=index,codec_type,codec_name:format=duration",
            "-of",
            "json",
            "-i",
            "pipe:0",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )

        async def _feed():
            try:
                async for chunk in stream_file_chunks(
                    tg_client, message, 0, file_size - 1, request=request
                ):
                    if proc.stdin is None:
                        break
                    proc.stdin.write(chunk)
                    await proc.stdin.drain()
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                try:
                    if proc.stdin:
                        proc.stdin.close()
                except Exception:
                    pass

        feed_task = asyncio.create_task(_feed())
        try:
            # NOTE: proc.communicate() cannot be used here — with input=None
            # it closes stdin immediately, racing _feed and truncating the
            # probe input to whatever was buffered in the first tick. Read
            # stdout to EOF while _feed writes, exactly like the remux path.
            out = await proc.stdout.read()
            await feed_task
            await proc.wait()
        finally:
            if not feed_task.done():
                feed_task.cancel()
                try:
                    await feed_task
                except BaseException:
                    pass
            if proc.returncode is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=5)
                except BaseException:
                    try:
                        proc.kill()
                    except Exception:
                        pass
        data = json.loads(out.decode(errors="ignore"))
        return _parse_cast_probe(data)
    except asyncio.CancelledError:
        raise
    except Exception as e:  # pragma: no cover - best-effort only
        logger.warning("cast probe failed: %s", e)
        return None


# Subtitle codecs that CANNOT be carried into MP4 via `-c:s mov_text`. Mapping a
# bitmap sub (PGS/DVD/DVB/…) breaks the whole remux, so we exclude exactly these
# and keep everything else (mov_text/tx3g for MP4, ass/ssa/srt/subrip/webvtt/text
# for MKV/WebM). Excluding bitmap codecs (rather than allowlisting text ones) is
# what avoids the regression where MP4's `mov_text` subs were wrongly dropped.
BITMAP_SUBS = {
    "hdmv_pgs_subtitle",
    "dvd_subtitle",
    "dvb_subtitle",
    "dvb_teletext",
    "eia_608",
    "eia_708",
    "arib_caption",
}


def _parse_cast_probe(data: dict) -> dict:
    """Pure: turn ffprobe JSON into the cast-remux decision inputs.

    Split out of ``_probe_cast_streams`` so it can be unit-tested without a real
    Telegram fetch. ``has_text_subs`` is True for any text subtitle codec (NOT an
    allowlist), so MP4's ``mov_text`` subs are kept.
    """
    streams = data.get("streams", [])
    audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
    audio_count = len(audio_streams)
    # Language of each audio stream, in file order (ordinal N -> 0:a:N).
    audio_langs = [(s.get("tags") or {}).get("language") for s in audio_streams]
    has_text_subs = any(
        s.get("codec_type") == "subtitle" and (s.get("codec_name") not in BITMAP_SUBS)
        for s in streams
    )
    duration = float(data.get("format", {}).get("duration") or 0) or None
    return {
        "audio_count": audio_count,
        "audio_langs": audio_langs,
        "has_text_subs": has_text_subs,
        "duration": duration,
    }


def _norm_lang(lang) -> str:
    parts = (lang or "").strip().lower().split()
    return parts[0] if parts else ""


def _resolve_cast_audio_map(probe, audio: int | None, audio_lang: str | None) -> str:
    """Pure: choose the ffmpeg audio map (`-map 0:a:N?` / `-map 0:a?`).

    Prefers an exact language match against the probed audio languages; falls back
    to the raw ffmpeg audio ordinal (clamped), then to all audio.
    """
    audio_langs = (probe or {}).get("audio_langs", []) or []
    audio_count = (probe or {}).get("audio_count", 0) or 0
    if audio_lang:
        req = _norm_lang(audio_lang)
        if len(req) >= 2:
            for i, lang in enumerate(audio_langs):
                nl = _norm_lang(lang)
                if nl and (nl == req or nl.startswith(req) or req.startswith(nl)):
                    return f"0:a:{i}?"
            logger.warning(
                "cast audio_lang %r not found in %s – falling back to all audio",
                req,
                audio_langs,
            )
            return "0:a?"
        logger.warning(
            "cast audio_lang %r too short – falling back to all audio", req
        )
        return "0:a?"
    if audio is not None and 0 <= audio < audio_count:
        return f"0:a:{audio}?"
    if audio is not None:
        logger.warning(
            "cast audio index %s out of range (have %s) – falling back to all audio",
            audio,
            audio_count,
        )
    return "0:a?"


def _build_cast_remux_cmd(
    audio_map: str, map_subs: bool, seek_time: float | None
) -> list:
    """Pure: build the ffmpeg argument list for the cast remux."""
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error"]
    if seek_time is not None:
        cmd += ["-ss", f"{seek_time:.3f}"]
    cmd += ["-i", "pipe:0", "-map", "0:v:0?", "-map", audio_map]
    if map_subs:
        cmd += ["-map", "0:s?"]
    cmd += ["-c:v", "copy", "-c:a", "copy"]
    if map_subs:
        cmd += ["-c:s", "mov_text"]
    cmd += [
        "-movflags",
        "frag_keyframe+empty_moov+faststart",
        "-brand",
        "mp42",
        "-f",
        "mp4",
        "pipe:1",
    ]
    return cmd


@router.get("/{file_id}/cast")
async def stream_for_cast(
    file_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_current_user_opt),
    audio: int | None = Query(
        None,
        description="Audio track index (0-based, ffmpeg audio ordinal) to use as default for Cast; kept for compatibility. Prefer audio_lang for exact selection.",
    ),
    audio_lang: str | None = Query(
        None,
        description="Language of the audio track to use as default for Cast (e.g. 'en','eng','english'). Mapped to the exact ffmpeg audio stream via probe, so it is robust even when the sender's track index differs from ffmpeg's audio ordinal.",
    ),
):
    """Cast-optimized stream: remuxes MKV → fragmented MP4 for Default Receiver.
    Query `?audio_lang=<lang>` selects the audio track whose language matches the
    requested one (mapped to the exact ffmpeg audio stream via probe); `?audio=N`
    (0-based ffmpeg audio ordinal) is accepted as a fallback when the track has no
    language. This lets the mobile's currently selected audio
    (`_uiState.audioTracks.find { isSelected }`) become the TV's default even though
    Default Receiver ignores `RemoteMediaClient.setActiveTrackIds()` for AUDIO per
    docs (only TEXT works on Default). Without either param, all audio tracks are
    kept (`-map 0:a?`) – useful for future Custom Receiver or for non-MKV where HLS
    would be needed.

    Default Media Receiver lists only MP4/WebM/MP2T as supported containers
    (https://developers.google.com/cast/docs/media) – MKV (`video/x-matroska`)
    fails to load regardless of codecs, even though local ExoPlayer (nextlib
    ffmpeg) handles it. This endpoint pipes the Telegram file through
    ``ffmpeg -c copy`` into ``-f mp4 -movflags frag_keyframe+empty_moov`` when
    the source is MKV, producing a Cast-playable fMP4 on the fly (no
    re-encode when codecs are already H264/AAC; HEVC/VP9/AV1 still play on
    capable Cast devices like Ultra/Google TV). Non-MKV files are streamed
    directly with ``video/mp4`` hint. CORS headers are included so
    MediaTrack VTT side-loads succeed (see CORSMiddleware note).
    Range is not supported for remuxed output (unknown length, chunked).
    """
    if not current_user:
        current_user = await _user_from_download_token(request, file_id, db)
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    result = await db.execute(
        select(File).where(File.id == file_id, File.user_id == current_user.id)
    )
    file = result.scalar_one_or_none()
    if not file:
        raise HTTPException(status_code=404, detail="File not found")
    message = await get_message_from_channel(file.channel_message_id)
    if not message:
        raise HTTPException(status_code=404, detail="Message not found in channel")

    is_mkv = (
        file.file_name.lower().endswith(".mkv")
        or (file.mime_type or "").lower() == "video/x-matroska"
    )
    # Non-MKV without audio selection: serve as MP4 passthrough (Shaka fMP4)
    # With ?audio_lang/<audio> we need to remux even for MP4 to select that audio as default
    # (Default ignores AUDIO MediaTracks, so we make the mobile's choice the file's sole default audio)
    if not is_mkv and audio is None and not audio_lang:
        mime_type = "video/mp4"
        mp4_name = file.file_name.rsplit(".", 1)[0] + ".mp4"
        headers = {
            "Content-Type": mime_type,
            "Content-Disposition": content_disposition("inline", mp4_name),
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, max-age=300",
            "Content-Length": str(file.file_size),
            "X-Accel-Buffering": "no",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
        }
        spawn_background(prefetch_first_batch_safe(tg_client, message, 0))

        async def passthrough():
            async for chunk in stream_file_chunks(
                tg_client, message, 0, file.file_size - 1, request=request
            ):
                yield chunk

        return StreamingResponse(passthrough(), media_type=mime_type, headers=headers)

    if shutil.which("ffmpeg") is None:
        raise HTTPException(
            status_code=501,
            detail="ffmpeg not installed on server – cannot remux MKV for Cast",
        )

    mp4_name = file.file_name.rsplit(".", 1)[0] + ".mp4"

    # Probe once (header only) so we can (a) map the requested audio to the exact
    # ffmpeg stream and (b) only map subtitle tracks that MP4 can actually carry.
    # Without this, an out-of-range audio index muxes NO audio, and bitmap subtitle
    # tracks (PGS/dvd_subtitle) make -c:s mov_text fail and kill the whole remux.
    probe = await _probe_cast_streams(message, file.file_size, request)
    audio_map = _resolve_cast_audio_map(probe, audio, audio_lang)
    # Keep subtitles only when the probe found text-capable subs; bitmap subs are
    # skipped so they can never break the whole remux.
    map_subs = bool(probe and probe["has_text_subs"])

    # Best-effort seeking: Range -> ffmpeg -ss (before -i) seeks the input while we
    # still feed the FULL file. Approximate byte<->time mapping via probe duration.
    range_header = request.headers.get("Range")
    seek_time = None
    start_byte = 0
    if range_header and probe and probe["duration"] and file.file_size:
        span = parse_range_header(range_header, file.file_size)
        if span is not None and span[1] >= 0:
            start_byte = span[0]
            seek_time = start_byte / file.file_size * probe["duration"]
    status_code = 206 if seek_time is not None else 200

    headers = {
        "Content-Type": "video/mp4",
        "Content-Disposition": content_disposition("inline", mp4_name),
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Type",
        "Accept-Ranges": "bytes",
        "X-Accel-Buffering": "no",
    }
    if seek_time is not None:
        headers["Content-Range"] = (
            f"bytes {start_byte}-{file.file_size - 1}/{file.file_size}"
        )

    spawn_background(prefetch_first_batch_safe(tg_client, message, 0))

    async def ffmpeg_remux_stream():
        # If ?audio_lang=<lang> (or ?audio=N fallback) is set, mux only that audio as
        # default so Default Receiver (which ignores AUDIO setActiveTrackIds per docs)
        # still plays the mobile's choice. Otherwise keep all audio for future Custom/HLS.
        # H.264 handling without Custom: keep -c:v copy (no re-encode) – H.264 High
        # Profile is supported on ALL Cast (1st/2nd Gen 720p/1080p, Ultra 4K). For
        # non-H.264 (HEVC/VP9/AV1) copy still produces MP4 that plays on capable
        # Cast (Ultra/Google TV with HEVC/VP9/AV1), while old Cast would need
        # transcode to H.264 (fallback below handles it if copy fails).
        cmd = _build_cast_remux_cmd(audio_map, map_subs, seek_time)
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        async def feed_stdin():
            try:
                # When seeking we still must feed the FULL file (ffmpeg discards
                # until -ss internally); for non-seek we feed from 0..size-1 too.
                async for chunk in stream_file_chunks(
                    tg_client, message, 0, file.file_size - 1, request=request
                ):
                    if proc.stdin is None:
                        break
                    proc.stdin.write(chunk)
                    await proc.stdin.drain()
                if proc.stdin:
                    proc.stdin.close()
            except Exception as e:
                logger.warning("cast remux feed_stdin aborted: %s", e)
                try:
                    if proc.stdin:
                        proc.stdin.close()
                except Exception:
                    pass

        feed_task = asyncio.create_task(feed_stdin())

        # Drain stderr while streaming. The pipe buffer is ~64 KB: an ffmpeg
        # that keeps logging (corrupt packets log one line each) fills it,
        # blocks on write and stops producing stdout, so the cast stalled until
        # the client gave up. Reading it only after proc.wait() made that
        # guaranteed. Keep just the tail for the exit log.
        stderr_tail = bytearray()

        async def drain_stderr():
            try:
                while proc.stderr is not None:
                    data = await proc.stderr.read(8192)
                    if not data:
                        break
                    if len(stderr_tail) < 8192:
                        stderr_tail.extend(data)
            except Exception:
                pass

        stderr_task = asyncio.create_task(drain_stderr())
        try:
            while True:
                out = await proc.stdout.read(64 * 1024)
                if not out:
                    break
                yield out
            rc = await proc.wait()
            if rc != 0:
                logger.warning(
                    "ffmpeg remux exited %d: %s",
                    rc,
                    stderr_tail.decode(errors="ignore")[:2000],
                )
        finally:
            feed_task.cancel()
            stderr_task.cancel()
            for task in (feed_task, stderr_task):
                try:
                    await task
                except BaseException:
                    pass
            try:
                proc.terminate()
            except Exception:
                pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=5)
            except BaseException:
                pass

    return StreamingResponse(
        ffmpeg_remux_stream(),
        media_type="video/mp4",
        headers=headers,
        status_code=status_code,
    )
