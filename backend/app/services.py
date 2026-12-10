"""
Shared business logic and database queries.
"""

from typing import List
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func
from sqlalchemy.orm import selectinload

from .models import File, WatchProgress
from sqlalchemy.orm import defer
from .media_types import classify_file_type
from .text_decode import repair_mojibake

# A film is finished once 90% of its runtime is behind the viewer. The fixed
# two-hour mark is only a fallback for rows with no known runtime (older
# progress saved before the client sent duration). Using the ratio means a
# three-hour film stopped at 2h05m still offers "continue", while a 40-minute
# episode stopped at 37 minutes does not.
WATCH_COMPLETE_RATIO = 0.90
WATCH_COMPLETE_SECONDS = 2 * 60 * 60


def watch_completed(
    position: int, duration: int | None, explicit: bool | None
) -> bool:
    """Finished when the client says so, or ~90% of the runtime was watched.

    With no known runtime, fall back to the two-hour mark.
    """
    if explicit is not None:
        return explicit
    if duration and duration > 0:
        return position >= duration * WATCH_COMPLETE_RATIO
    return position >= WATCH_COMPLETE_SECONDS


def add_urls_to_file(file: File) -> dict:
    """Add stream and thumbnail URLs to file response."""
    # Recompute the effective type from mime/extension so pre-migration rows
    # (e.g. .mkv stored as "document") render correctly even before the
    # startup DB reclassification catches up.
    effective_type = classify_file_type(file.file_name, file.mime_type)
    _watch_duration = (
        file.watch_progress[0].duration
        if file.watch_progress and file.watch_progress[0].duration
        else None
    )
    data = {
        "id": file.id,
        "user_id": file.user_id,
        "folder_id": file.folder_id,
        "file_id": file.file_id,
        "file_unique_id": file.file_unique_id,
        # Repair upstream mojibake (e.g. "SDR Ã—" for "SDR ×") at the display
        # boundary so already-stored rows render correctly on every client.
        "file_name": repair_mojibake(file.file_name),
        "file_size": file.file_size,
        "mime_type": file.mime_type,
        "file_type": effective_type,
        # Fall back to the client-supplied runtime from watch progress when
        # the file row has no duration (common for Telegram documents):
        # without it clients compute progressPercent = 0 for watched files.
        "duration": file.duration or _watch_duration,
        "width": file.width,
        "height": file.height,
        "created_at": file.created_at,
        "updated_at": file.updated_at,
        "stream_url": f"/api/stream/{file.id}",
        "thumbnail_url": f"/api/stream/{file.id}/thumbnail"
        if file.thumbnail_file_id
        else None,
        "last_pos": file.watch_progress[0].position if file.watch_progress else 0,
        # Native clients (TV/mobile) read "progress" (FileItem.watchProgress);
        # without this key their progress bars always render empty.
        "progress": file.watch_progress[0].position if file.watch_progress else 0,
    }

    if file.public_hash:
        data["public_hash"] = file.public_hash
        data["public_stream_url"] = f"/api/stream/s/{file.public_hash}"
        data["public_watch_url"] = f"/w/{file.public_hash}"

    return data


async def fetch_recent_files(db: AsyncSession, user_id: int, limit: int) -> List[File]:
    """Get recently added files across all folders."""
    query = (
        select(File)
        .where(File.user_id == user_id)
        .options(selectinload(File.watch_progress), defer(File.thumbnail_data))
        .order_by(desc(File.created_at))
        .limit(limit)
    )
    result = await db.execute(query)
    return result.scalars().all()


async def fetch_continue_watching_files(
    db: AsyncSession, user_id: int, limit: int
) -> List[File]:
    """Get files with watch progress (not finished).

    A row counts as unfinished while its position is below 90% of the known
    runtime, or below the two-hour fallback when the runtime is unknown. The
    client-supplied duration wins over the stored file duration, because it is
    what the player actually measured.
    """
    runtime = func.coalesce(WatchProgress.duration, File.duration)
    cutoff = func.coalesce(
        func.nullif(runtime, 0) * WATCH_COMPLETE_RATIO, WATCH_COMPLETE_SECONDS
    )
    query = (
        select(File)
        .join(WatchProgress, File.id == WatchProgress.file_id)
        .where(
            File.user_id == user_id,
            WatchProgress.user_id == user_id,
            WatchProgress.position > 0,
            WatchProgress.position < cutoff,
            WatchProgress.completed.is_(False),
        )
        .options(selectinload(File.watch_progress), defer(File.thumbnail_data))
        .order_by(desc(WatchProgress.updated_at))
        .limit(limit)
    )
    result = await db.execute(query)
    return result.scalars().unique().all()
