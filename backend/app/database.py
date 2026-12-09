"""
app/database.py — SQLAlchemy async engine and session management.
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase

from app.config import get_settings

settings = get_settings()

is_sqlite = "sqlite" in settings.database_url

_engine_kwargs = (
    {"connect_args": {"check_same_thread": False}}
    if is_sqlite
    else {
        "pool_size": 10,
        "max_overflow": 20,
        "pool_pre_ping": False,
        "pool_recycle": 180,
        "connect_args": {"statement_cache_size": 0, "command_timeout": 30},
    }
)

engine = create_async_engine(
    settings.database_url,
    echo=False,
    **_engine_kwargs,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
    autocommit=False,
)


class Base(DeclarativeBase):
    pass


async def init_db() -> None:
    """Create all tables if they do not exist and ensure SQLite compatibility."""
    from app.models import user, workspace, scheduled_scan, scan, finding  # noqa: F401
    from app.services.cache_service import cache

    async with cache._lock:
        cache._memory.clear()
        cache._rate_buckets.clear()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

        from sqlalchemy import text
        if conn.dialect.name == "sqlite":
            async def _ensure_sqlite_cols(table: str, cols: dict[str, str]) -> None:
                try:
                    res = await conn.execute(text(f"PRAGMA table_info({table})"))
                    existing = {row[1] for row in res.fetchall()}
                    for col_name, col_def in cols.items():
                        if col_name not in existing:
                            await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}"))
                except Exception:
                    pass

            await _ensure_sqlite_cols("scans", {
                "user_id": "VARCHAR(64)",
                "user_email": "VARCHAR(255)",
                "workspace_id": "VARCHAR(36)",
                "schedule_id": "VARCHAR(36)",
                "scheduled_for": "DATETIME",
                "execution_attempts": "INTEGER DEFAULT 1",
            })
            await _ensure_sqlite_cols("users", {
                "e2ee_public_key": "TEXT",
                "e2ee_encrypted_backup": "TEXT",
            })


async def get_db():
    """FastAPI dependency — yield a database session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()
