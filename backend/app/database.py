"""
Database setup with SQLAlchemy async support.
Supports both SQLite (for development) and PostgreSQL (for production).
"""

import logging
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.engine import make_url
from sqlalchemy import event, inspect as sa_inspect, text
from .config import get_settings
from .utils import strip_channel_handle

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setLevel(logging.DEBUG)
    _h.setFormatter(logging.Formatter("database %(levelname)s: %(message)s"))
    logger.addHandler(_h)
    logger.propagate = False
settings = get_settings()

# Mirrors services.WATCH_COMPLETE_SECONDS / WATCH_COMPLETE_RATIO. Kept local
# because the model layer imports Base from this module, so importing services
# here would be circular.
_WATCH_COMPLETE_SECONDS = 2 * 60 * 60
_WATCH_COMPLETE_RATIO = 0.90

# Convert database URL for async drivers and handle query params
url = make_url(settings.database_url)

# Ports used by connection poolers that run in transaction mode (pgBouncer's
# 6432, Supabase's 6543). They hand each transaction to a different backend
# connection, so server-side prepared statements cannot survive between
# statements.
_POOLER_PORTS = {6432, 6543}


def _is_pooled_postgres(pg_url) -> bool:
    """True when the URL points at a transaction-mode pooler.

    Detected by port, or explicitly via ``?pgbouncer=true`` for poolers on a
    custom port.
    """
    flag = str(pg_url.query.get("pgbouncer", "")).strip().lower()
    if flag in {"1", "true", "yes", "on"}:
        return True
    # Neon's pooler is pgbouncer in transaction mode too, but it is named by
    # host (ep-xxx-pooler.<region>.aws.neon.tech) and keeps port 5432, so the
    # port check alone would miss it and every cached prepared statement would
    # eventually fail with DuplicatePreparedStatementError.
    if "-pooler" in (pg_url.host or "").lower():
        return True
    try:
        return pg_url.port in _POOLER_PORTS
    except (TypeError, ValueError):
        return False


if url.drivername == "postgresql":
    url = url.set(drivername="postgresql+asyncpg")
    # Extract non-asyncpg params from URL query
    query = dict(url.query)
    ssl_mode = query.pop("sslmode", None)
    query.pop("schema", None)
    # libpq-only option (libpq does SCRAM channel binding). asyncpg negotiates
    # channel binding itself and rejects the keyword outright, so a URL copied
    # from the Neon/Supabase dashboard fails to connect until it is dropped.
    query.pop("channel_binding", None)
    pooled = _is_pooled_postgres(url)
    query.pop("pgbouncer", None)
    url = url.set(query=query)
    connect_args = {}
    if ssl_mode:
        connect_args["ssl"] = ssl_mode
    if pooled:
        # asyncpg names cached statements "__asyncpg_stmt_N__" per connection.
        # Behind a transaction pooler a later transaction can land on a backend
        # where that name is already taken, which fails the connection with
        # DuplicatePreparedStatementError ("prepared statement
        # __asyncpg_stmt_1__ already exists"). Disable both the SQLAlchemy-level
        # cache (prepared_statement_cache_size) and asyncpg's own cache
        # (statement_cache_size) for pooled URLs. Costs a re-Parse per query,
        # which is what the pooler requires anyway.
        connect_args["prepared_statement_cache_size"] = 0
        connect_args["statement_cache_size"] = 0
        logger.info(
            "PostgreSQL pooler detected (port %s) — prepared statement caches disabled",
            url.port,
        )
    engine = create_async_engine(
        url,
        echo=False,
        pool_pre_ping=True,
        pool_recycle=1800,
        pool_size=5,
        max_overflow=5,
        connect_args=connect_args,
    )
elif url.drivername.startswith("sqlite"):
    url = url.set(drivername="sqlite+aiosqlite")
    engine = create_async_engine(
        url,
        echo=False,
        pool_pre_ping=True,
        connect_args={"check_same_thread": False},
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        # FULL (not NORMAL): with NORMAL a power cut can silently lose the
        # most recent committed transactions — for this app those are exactly
        # the watch-progress writes the user just watched. FULL fsyncs per
        # commit; progress commits are ~1/10s so the cost is negligible.
        # Production runs Neon Postgres, whose default synchronous_commit=on
        # already gives this durability per commit.
        cursor.execute("PRAGMA synchronous=FULL")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
else:
    engine = create_async_engine(
        url,
        echo=False,
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=5,
    )
async_session = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_db():
    """Dependency for getting database session."""
    async with async_session() as session:
        try:
            yield session
        finally:
            await session.close()


def _apply_rls_lockdown(sync_conn):
    """Postgres-only defense-in-depth for Supabase deployments.

    Enables Row Level Security (default-deny: enabled but with NO policies)
    on every model table and strips grants from Supabase's public API roles,
    so PostgREST / supabase-js clients can never read or write app data even
    with valid anon/service keys. The backend connects as the table owner,
    which bypasses RLS unless FORCE is used (we never force).

    Idempotent; runs on every startup so tables added by new models are
    locked automatically. No-op on other dialects (e.g. SQLite in tests).
    See sql/001_tier1_rls_lockdown.sql for the standalone equivalent.
    """
    if sync_conn.dialect.name != "postgresql":
        return
    for table_name in Base.metadata.tables:
        enabled = sync_conn.exec_driver_sql(
            "SELECT c.relrowsecurity FROM pg_class c "
            "JOIN pg_namespace n ON n.oid = c.relnamespace "
            f"WHERE n.nspname = 'public' AND c.relname = '{table_name}'"
        ).scalar()
        sync_conn.exec_driver_sql(
            f'ALTER TABLE public."{table_name}" ENABLE ROW LEVEL SECURITY'
        )
        if not enabled:
            logger.info("RLS: enabled row level security on %s", table_name)
    for role in ("anon", "authenticated", "service_role"):
        exists = sync_conn.exec_driver_sql(
            f"SELECT 1 FROM pg_roles WHERE rolname = '{role}'"
        ).scalar()
        if exists:
            sync_conn.exec_driver_sql(
                f'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "{role}"'
            )
            sync_conn.exec_driver_sql(
                f'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "{role}"'
            )


def _migration_column_default(col) -> str:
    """SQL literal for a NOT NULL column being added by the auto-migrator.

    Prefers the model's server default, then its Python default. A Python
    callable (``default=_utcnow``) cannot be inlined into DDL — the old code
    interpolated it as ``DEFAULT <function utcnow at 0x...>``, which both
    SQLite and Postgres reject, crashing the whole boot during migration — so
    it falls through to a type-based literal.
    """
    if col.server_default is not None:
        arg = getattr(col.server_default, "arg", None)
        if arg is not None:
            return str(arg)
    if col.default is not None:
        arg = col.default.arg
        if isinstance(arg, bool):
            return "TRUE" if arg else "FALSE"
        if isinstance(arg, (int, float)):
            return str(arg)
        if isinstance(arg, str):
            return "'" + arg.replace("'", "''") + "'"

    type_name = col.type.__class__.__name__.upper()
    if "INT" in type_name:
        return "0"
    if "BOOL" in type_name:
        return "FALSE"
    if "DATETIME" in type_name or "TIMESTAMP" in type_name:
        return "CURRENT_TIMESTAMP"
    if "TEXT" in type_name or "VARCHAR" in type_name or "STRING" in type_name:
        return "''"
    if "FLOAT" in type_name or "NUMERIC" in type_name or "DECIMAL" in type_name:
        return "0"
    return "NULL"


_SCHEMA_FP_KEY = "schema_fingerprint_v1"


def _schema_fingerprint() -> str:
    """Stable hash of the model schema (tables, columns, indexes).

    The auto-migrator used to re-inspect every table on every boot: ~14
    catalog round-trips plus the per-table RLS ALTERs, which cost 3-4 s per
    restart against a remote Postgres. The schema only changes when the code
    does, so store this fingerprint in app_meta and skip the whole block when
    it matches — a new column/index changes the hash and re-runs the migration.
    """
    import hashlib

    parts: list[str] = []
    for name, table in sorted(Base.metadata.tables.items()):
        for col in sorted(table.columns, key=lambda c: c.name):
            parts.append(f"c:{name}.{col.name}:{col.type}:{col.nullable}")
        for idx in sorted(table.indexes, key=lambda i: i.name or ""):
            cols = ",".join(sorted(c.name for c in idx.columns))
            parts.append(f"i:{name}.{idx.name}:{cols}:{idx.unique}")
    return hashlib.sha1("\n".join(parts).encode()).hexdigest()


async def init_db():
    """Create all tables and auto-migrate missing columns."""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    fingerprint = _schema_fingerprint()
    async with engine.begin() as conn:
        stored = (
            await conn.execute(
                text("SELECT value FROM app_meta WHERE key = :k"),
                {"k": _SCHEMA_FP_KEY},
            )
        ).scalar()

    if stored != fingerprint:
        # Auto-migrate: add columns that exist in models but not in the actual DB
        def _migrate(sync_conn):
            inspector = sa_inspect(sync_conn)
            for table_name, table in Base.metadata.tables.items():
                existing = {c["name"]: c for c in inspector.get_columns(table_name)}
                for col in table.columns:
                    # Widen VARCHAR columns that are shorter in the DB
                    # than in the model (login_codes.code 6 -> 8 for
                    # 8-char login codes). Postgres-only: SQLite types
                    # are affinities and ignore length. The fingerprint
                    # includes column types, so this runs on the boot
                    # where the model length changes.
                    if col.name in existing and sync_conn.dialect.name == "postgresql":
                        from sqlalchemy import String as _String

                        db_type = existing[col.name].get("type")
                        if (
                            isinstance(col.type, _String)
                            and isinstance(db_type, _String)
                            and db_type.length
                            and col.type.length
                            and db_type.length < col.type.length
                        ):
                            col_type = col.type.compile(sync_conn.dialect)
                            sync_conn.exec_driver_sql(
                                f"ALTER TABLE {table_name} ALTER COLUMN {col.name} TYPE {col_type}"
                            )
                            logger.info(
                                "Migrated: widened column %s.%s to %s",
                                table_name,
                                col.name,
                                col_type,
                            )
                    if col.name not in existing:
                        col_type = col.type.compile(sync_conn.dialect)
                        sql_parts = [
                            f"ALTER TABLE {table_name} ADD COLUMN {col.name} {col_type}"
                        ]
                        if not col.nullable:
                            sql_parts.append("NOT NULL")
                            sql_parts.append(
                                f"DEFAULT {_migration_column_default(col)}"
                            )
                        sql = " ".join(sql_parts)
                        sync_conn.exec_driver_sql(sql)
                        logger.info(
                            "Migrated: added column %s.%s (%s)",
                            table_name,
                            col.name,
                            col_type,
                        )

            # Auto-migrate: create indexes that exist in models but not in the DB
            for table_name, table in Base.metadata.tables.items():
                existing = set()
                for idx in inspector.get_indexes(table_name):
                    existing.add(idx["name"])
                for idx in table.indexes:
                    if idx.name in existing:
                        continue
                    cols = ", ".join(c.name for c in idx.columns)
                    unique = "UNIQUE " if idx.unique else ""
                    sql = f"CREATE {unique}INDEX IF NOT EXISTS {idx.name} ON {table_name} ({cols})"
                    sync_conn.exec_driver_sql(sql)
                    logger.info(
                        "Migrated: created index %s on %s (%s)",
                        idx.name,
                        table_name,
                        cols,
                    )

            # Keep every table (including newly added models) locked down.
            _apply_rls_lockdown(sync_conn)

        async with engine.begin() as conn:
            await conn.run_sync(_migrate)

        # Record the fingerprint only after the migration succeeded, so a
        # failure mid-way re-runs on the next boot instead of being masked.
        async with engine.begin() as conn:
            updated = await conn.execute(
                text("UPDATE app_meta SET value = :v WHERE key = :k"),
                {"v": fingerprint, "k": _SCHEMA_FP_KEY},
            )
            if updated.rowcount == 0:
                await conn.execute(
                    text("INSERT INTO app_meta (key, value) VALUES (:k, :v)"),
                    {"k": _SCHEMA_FP_KEY, "v": fingerprint},
                )

    # One-time: strip Telegram @channel handles that upstreams bake into
    # forwarded filenames ("@SomeChannel - Movie.mkv"). Guarded by app_meta so
    # a large library is not rescanned on every boot.
    async with engine.begin() as conn:
        done = (
            await conn.execute(
                text(
                    "SELECT value FROM app_meta "
                    "WHERE key = 'channel_handles_stripped'"
                )
            )
        ).scalar()
        if not done:
            rows = (
                await conn.execute(text("SELECT id, file_name FROM files"))
            ).all()
            changed = 0
            for fid, fname in rows:
                cleaned = strip_channel_handle(fname)
                if cleaned and cleaned != fname:
                    await conn.execute(
                        text("UPDATE files SET file_name = :n WHERE id = :id"),
                        {"n": cleaned, "id": fid},
                    )
                    changed += 1
            # Same rule as the continue-watching query: past two hours is
            # finished, so existing rows should agree with the new filter.
            marked = (
                await conn.execute(
                    text(
                        "UPDATE watch_progress SET completed = TRUE "
                        "WHERE position >= :cutoff AND completed = FALSE"
                    ),
                    {"cutoff": _WATCH_COMPLETE_SECONDS},
                )
            ).rowcount
            await conn.execute(
                text(
                    "INSERT INTO app_meta (key, value) "
                    "VALUES ('channel_handles_stripped', '1')"
                )
            )
            if changed:
                logger.info(
                    "Stripped @channel handles from %d file name(s)", changed
                )
            if marked:
                logger.info(
                    "Marked %d watch-progress row(s) complete at the 2h mark",
                    marked,
                )

    # One-time: replace the fixed two-hour completion mark with 90% of the
    # known runtime. The old rule retired long films stopped mid-way; un-mark
    # those, then complete anything genuinely past 90%.
    async with engine.begin() as conn:
        done = (
            await conn.execute(
                text(
                    "SELECT value FROM app_meta "
                    "WHERE key = 'watch_complete_ratio_v2'"
                )
            )
        ).scalar()
        if not done:
            unmarked = (
                await conn.execute(
                    text(
                        "UPDATE watch_progress SET completed = FALSE "
                        "WHERE completed = TRUE "
                        "AND position >= :fallback "
                        "AND duration IS NOT NULL AND duration > :fallback "
                        "AND position < duration * CAST(:ratio AS numeric)"
                    ),
                    {
                        "fallback": _WATCH_COMPLETE_SECONDS,
                        "ratio": _WATCH_COMPLETE_RATIO,
                    },
                )
            ).rowcount
            marked = (
                await conn.execute(
                    text(
                        "UPDATE watch_progress SET completed = TRUE "
                        "WHERE completed = FALSE "
                        "AND duration IS NOT NULL AND duration > 0 "
                        "AND position >= duration * CAST(:ratio AS numeric)"
                    ),
                    {"ratio": _WATCH_COMPLETE_RATIO},
                )
            ).rowcount
            await conn.execute(
                text(
                    "INSERT INTO app_meta (key, value) "
                    "VALUES ('watch_complete_ratio_v2', '1')"
                )
            )
            if unmarked:
                logger.info(
                    "Un-marked %d long film(s) wrongly retired at the 2h mark",
                    unmarked,
                )
            if marked:
                logger.info(
                    "Marked %d watch-progress row(s) complete at 90%% runtime",
                    marked,
                )

    # One-time corrective pass: the rules above only ever *added* completion
    # flags, so rows retired by older logic can sit below 90% and wrongly hide
    # a film from Continue watching. Align every row with the 90% rule (and the
    # two-hour fallback for rows with no runtime).
    async with engine.begin() as conn:
        done = (
            await conn.execute(
                text(
                    "SELECT value FROM app_meta "
                    "WHERE key = 'watch_complete_ratio_v3'"
                )
            )
        ).scalar()
        if not done:
            unmarked = (
                await conn.execute(
                    text(
                        "UPDATE watch_progress SET completed = FALSE "
                        "FROM files "
                        "WHERE files.id = watch_progress.file_id "
                        "AND watch_progress.completed = TRUE "
                        "AND coalesce(watch_progress.duration, files.duration) > 0 "
                        "AND watch_progress.position "
                        "< coalesce(watch_progress.duration, files.duration) "
                        "* CAST(:ratio AS numeric)"
                    ),
                    {"ratio": _WATCH_COMPLETE_RATIO},
                )
            ).rowcount
            marked = (
                await conn.execute(
                    text(
                        "UPDATE watch_progress SET completed = TRUE "
                        "FROM files "
                        "WHERE files.id = watch_progress.file_id "
                        "AND watch_progress.completed = FALSE "
                        "AND coalesce(watch_progress.duration, files.duration) > 0 "
                        "AND watch_progress.position "
                        ">= coalesce(watch_progress.duration, files.duration) "
                        "* CAST(:ratio AS numeric)"
                    ),
                    {"ratio": _WATCH_COMPLETE_RATIO},
                )
            ).rowcount
            await conn.execute(
                text(
                    "INSERT INTO app_meta (key, value) "
                    "VALUES ('watch_complete_ratio_v3', '1')"
                )
            )
            if unmarked:
                logger.info(
                    "Un-marked %d stale watch-progress row(s) below 90%% runtime",
                    unmarked,
                )
            if marked:
                logger.info(
                    "Re-marked %d watch-progress row(s) past 90%% runtime",
                    marked,
                )

    # Data migration: reclassify files whose stored file_type doesn't match
    # their mime/extension (e.g. .mkv delivered as a Telegram document was
    # stored as "document"). ONE-TIME, guarded by an app_meta flag: the scan
    # reads every file row and issues one UPDATE per changed row inside a
    # single transaction — too slow to repeat on every boot of a large
    # library. Files inserted after this fixup are classified at insert time.
    from .media_types import classify_file_type

    async with engine.begin() as conn:
        done = (
            await conn.execute(
                text("SELECT value FROM app_meta WHERE key = 'file_type_reclassified'")
            )
        ).scalar()
        if done:
            return
        rows = (
            await conn.execute(
                text("SELECT id, file_name, mime_type, file_type FROM files")
            )
        ).all()
        changed = 0
        for fid, fname, mime, ftype in rows:
            effective = classify_file_type(fname, mime)
            if effective != ftype:
                await conn.execute(
                    text("UPDATE files SET file_type = :t WHERE id = :id"),
                    {"t": effective, "id": fid},
                )
                changed += 1
                logger.info("Reclassified file %s: %s -> %s", fid, ftype, effective)
        await conn.execute(
            text(
                "INSERT INTO app_meta (key, value) VALUES ('file_type_reclassified', '1')"
            )
        )
        if changed:
            logger.info(
                "Reclassification complete: %d file(s) fixed (will not run again)",
                changed,
            )
