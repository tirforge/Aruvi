"""
TV-specific API endpoints optimized for Android TV clients.
"""

import asyncio
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func
from sqlalchemy.orm import selectinload, defer

from ..database import get_db, async_session
from ..models import File, User, Folder
from ..auth import get_current_user
from ..config import get_settings
from ..services import (
    add_urls_to_file,
    fetch_recent_files,
    fetch_continue_watching_files,
)

router = APIRouter(prefix="/tv", tags=["TV"])
settings = get_settings()


async def _fetch_top_level_folders(user_id: int) -> list:
    """Top-level folders with SUBTREE file counts, on its own session.

    Counts roll up over subfolders (same rule as /folders): a root folder
    whose files all live in subfolders must not report "0 files" on TV home.
    """
    from .folders import _subtree_counts

    async with async_session() as session:
        file_count_subq = (
            select(func.count(File.id))
            .where(File.folder_id == Folder.id)
            .correlate(Folder)
            .scalar_subquery()
        )
        folders_query = (
            select(Folder, file_count_subq.label("file_count"))
            .where(Folder.user_id == user_id)
            .order_by(Folder.name)
        )
        result = await session.execute(folders_query)
        rows = result.all()
        totals = _subtree_counts(rows)
        return [
            {
                "id": f.id,
                "name": f.name,
                "parent_id": f.parent_id,
                "file_count": totals.get(f.id, fc),
            }
            for f, fc in rows
            if f.parent_id is None
        ]


async def _fetch_continue_watching_payload(user_id: int, limit: int) -> list:
    """Continue-watching payload on its own session (safe for gather)."""
    async with async_session() as session:
        files = await fetch_continue_watching_files(session, user_id, limit)
        return [add_urls_to_file(f) for f in files]


async def _fetch_recent_payload(user_id: int, limit: int) -> list:
    """Recent-files payload on its own session (safe for gather)."""
    async with async_session() as session:
        files = await fetch_recent_files(session, user_id, limit)
        return [add_urls_to_file(f) for f in files]


@router.get("/browse")
async def tv_browse(
    current_user: User = Depends(get_current_user),
):
    """
    Get TV home screen data in a single request.
    Returns continue watching, recent files, and folders.
    Optimized for TV client to minimize API calls.
    """
    # Run the 3 payload queries concurrently (each on its own session so
    # asyncio.gather does not hit the "session used concurrently" guard).
    continue_watching, recent_files, folders = await asyncio.gather(
        _fetch_continue_watching_payload(current_user.id, 20),
        _fetch_recent_payload(current_user.id, 20),
        _fetch_top_level_folders(current_user.id),
    )

    return {
        "continue_watching": continue_watching,
        "recent": recent_files,
        "folders": folders,
    }


@router.get("/revision")
async def tv_revision(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Lightweight revision snapshot used by the TV client to decide whether the
    full /browse payload needs refetching. One query with scalar subqueries,
    all scoped to the current user. NULL when a table is empty.
    """
    query = select(
        select(func.max(File.created_at))
        .where(File.user_id == current_user.id)
        .scalar_subquery()
        .label("files_created_at"),
        select(func.max(File.updated_at))
        .where(File.user_id == current_user.id)
        .scalar_subquery()
        .label("files_updated_at"),
        select(func.max(Folder.updated_at))
        .where(Folder.user_id == current_user.id)
        .scalar_subquery()
        .label("folders_updated_at"),
    )
    result = await db.execute(query)
    row = result.one()
    return {
        "files_created_at": row.files_created_at,
        "files_updated_at": row.files_updated_at,
        "folders_updated_at": row.folders_updated_at,
    }


@router.get("/continue")
async def tv_continue_watching(
    limit: int = Query(20, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get continue watching list for TV."""
    files = await fetch_continue_watching_files(db, current_user.id, limit)
    return [add_urls_to_file(f) for f in files]


@router.get("/recent")
async def tv_recent_files(
    limit: int = Query(20, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get recently added files for TV."""
    files = await fetch_recent_files(db, current_user.id, limit)
    return [add_urls_to_file(f) for f in files]


@router.get("/search")
async def tv_search(
    q: str = Query(..., min_length=1, max_length=200),
    limit: int = Query(30, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Search files for TV client."""
    # Search files by name
    files_query = (
        select(File)
        .where(
            File.user_id == current_user.id,
            File.file_name.icontains(q, autoescape=True),
        )
        .options(selectinload(File.watch_progress), defer(File.thumbnail_data))
        .order_by(desc(File.created_at))
        .limit(limit)
    )
    files_result = await db.execute(files_query)
    files = files_result.scalars().all()

    # Search folders by name
    folders_query = (
        select(Folder)
        .where(
            Folder.user_id == current_user.id,
            Folder.name.icontains(q, autoescape=True),
        )
        .order_by(Folder.name)
        .limit(20)
    )
    folders_result = await db.execute(folders_query)
    folders = folders_result.scalars().all()

    return {
        "files": [add_urls_to_file(f) for f in files],
        "folders": [
            {"id": f.id, "name": f.name, "parent_id": f.parent_id} for f in folders
        ],
    }


@router.get("/folder/{folder_id}")
async def tv_folder_detail(
    folder_id: int,
    limit: int = Query(200, ge=1, le=1000, description="Max files to return"),
    offset: int = Query(0, ge=0, description="Pagination offset"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Get folder details with files and subfolders for TV client.
    Returns folder info, subfolders, files, and parent path for navigation.
    """
    from fastapi import HTTPException

    # Get the folder
    folder_result = await db.execute(
        select(Folder).where(Folder.id == folder_id, Folder.user_id == current_user.id)
    )
    folder = folder_result.scalar_one_or_none()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    # Get subfolders
    subfolders_result = await db.execute(
        select(Folder)
        .where(Folder.user_id == current_user.id, Folder.parent_id == folder_id)
        .order_by(Folder.name)
    )
    subfolders = subfolders_result.scalars().all()

    # Get files in this folder (paginated — a folder with tens of thousands
    # of files must not load and serialize every row in one response)
    files_result = await db.execute(
        select(File)
        .where(File.user_id == current_user.id, File.folder_id == folder_id)
        .options(selectinload(File.watch_progress), defer(File.thumbnail_data))
        .order_by(File.file_name)
        .offset(offset)
        .limit(limit)
    )
    files = files_result.scalars().all()

    total_result = await db.execute(
        select(func.count())
        .select_from(File)
        .where(File.user_id == current_user.id, File.folder_id == folder_id)
    )
    total_files = total_result.scalar() or 0

    # Build parent path by climbing parent_id one PK lookup at a time.
    # (Was: load EVERY folder the user owns into a dict -- O(library size)
    # per folder open, the main cost when folder loading felt slow with
    # large libraries. Depth is playlist nesting depth, typically < 10.)
    parent_path = []
    if folder.parent_id:
        chain: list[Folder] = []
        seen: set[int] = {folder.id}
        current = folder
        while current.parent_id and current.parent_id not in seen:
            # `seen` guards against a corrupted parent chain looping forever.
            seen.add(current.parent_id)
            parent = await db.get(Folder, current.parent_id)
            if parent is None or parent.user_id != current_user.id:
                break
            chain.append(parent)
            current = parent
        for a in reversed(chain):
            parent_path.append(
                {
                    "id": a.id,
                    "name": a.name,
                    "parent_id": a.parent_id,
                    "user_id": a.user_id,
                    "created_at": a.created_at.isoformat() if a.created_at else None,
                    "updated_at": a.updated_at.isoformat() if a.updated_at else None,
                }
            )

    return {
        "folder": {
            "id": folder.id,
            "name": folder.name,
            "parent_id": folder.parent_id,
            "user_id": folder.user_id,
            "created_at": folder.created_at.isoformat() if folder.created_at else None,
            "updated_at": folder.updated_at.isoformat() if folder.updated_at else None,
        },
        "subfolders": [
            {
                "id": sf.id,
                "name": sf.name,
                "parent_id": sf.parent_id,
                "user_id": sf.user_id,
                "created_at": sf.created_at.isoformat() if sf.created_at else None,
                "updated_at": sf.updated_at.isoformat() if sf.updated_at else None,
            }
            for sf in subfolders
        ],
        "files": [add_urls_to_file(f) for f in files],
        "total_files": total_files,
        "limit": limit,
        "offset": offset,
        "parent_path": parent_path,
    }
