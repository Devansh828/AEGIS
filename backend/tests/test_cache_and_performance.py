import asyncio
import uuid
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app import database as app_db
from app.api.auth import create_access_token
from app.database import get_db
from app.main import app
from app.models.user import User
from app.services.cache_service import CacheService, cache


@pytest.mark.asyncio
async def test_cache_service_memory_ttl_and_rate_limit():
    c = CacheService()
    await c.set_json("user:1", {"name": "Alice"}, ttl_seconds=30)
    assert await c.get_json("user:1") == {"name": "Alice"}

    await c.set_json("ws:a:1", 1, ttl_seconds=30)
    await c.set_json("ws:a:2", 2, ttl_seconds=30)
    await c.set_json("ws:b:1", 3, ttl_seconds=30)
    await c.delete_prefix("ws:a:")
    assert await c.get_json("ws:a:1") is None
    assert await c.get_json("ws:a:2") is None
    assert await c.get_json("ws:b:1") == 3

    allowed1, rem1 = await c.check_rate_limit("scan:u1", limit=2, window_seconds=60)
    allowed2, rem2 = await c.check_rate_limit("scan:u1", limit=2, window_seconds=60)
    allowed3, rem3 = await c.check_rate_limit("scan:u1", limit=2, window_seconds=60)
    assert (allowed1, rem1) == (True, 1)
    assert (allowed2, rem2) == (True, 0)
    assert (allowed3, rem3) == (False, 0)


@pytest.mark.asyncio
async def test_cache_service_redis_mode_with_graceful_fallback():
    c = CacheService()
    fake_redis = AsyncMock()
    fake_redis.get.return_value = '{"ok": true}'
    c._redis = fake_redis
    assert c.backend_mode == "redis"
    assert await c.get_json("probe") == {"ok": True}

    # If Redis raises transiently, CacheService transparently falls back to memory
    await c.set_json("local", {"v": 42}, ttl_seconds=60)
    c._memory[c._prefixed("fallback_key")] = (9e18, {"cached": "mem"})
    fake_redis.get.side_effect = ConnectionError("Redis unreachable")
    assert await c.get_json("fallback_key") == {"cached": "mem"}


@pytest.mark.asyncio
async def test_rbac_workspaces_and_analytics_cache_hits_and_invalidation(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'perf.db'}")
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(app_db, "engine", engine)
    monkeypatch.setattr(app_db, "AsyncSessionLocal", session_factory)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    await app_db.init_db()

    query_count = 0

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def _count_queries(*_args, **_kwargs):
        nonlocal query_count
        query_count += 1

    owner_id = str(uuid.uuid4())
    async with session_factory() as db:
        db.add(User(id=owner_id, email="perf@aegis.test", full_name="Perf User"))
        await db.commit()

    headers = {"Authorization": f"Bearer {create_access_token(owner_id, 'perf@aegis.test')}"}

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            ws = await client.post("/api/workspaces", json={"name": "Speed Lab"}, headers=headers)
            assert ws.status_code == 201
            ws_id = ws.json()["id"]

            # Cold /workspaces call hits DB; warm call executes 0 SQL queries
            r1 = await client.get("/api/workspaces", headers=headers)
            assert r1.status_code == 200
            q_before = query_count
            r2 = await client.get("/api/workspaces", headers=headers)
            assert r2.status_code == 200
            assert query_count == q_before

            # Cold /analytics hits DB; warm /analytics executes 0 SQL queries
            a1 = await client.get(f"/api/workspaces/{ws_id}/analytics", headers=headers)
            assert a1.status_code == 200
            assert a1.json()["tasks"]["open"] == 0
            q_before = query_count
            a2 = await client.get(f"/api/workspaces/{ws_id}/analytics", headers=headers)
            assert a2.status_code == 200
            assert query_count == q_before

            # Creating a task invalidates tasks & analytics cache cleanly
            t = await client.post(
                f"/api/workspaces/{ws_id}/tasks",
                json={"title": "Verify cache invalidation", "priority": "high"},
                headers=headers,
            )
            assert t.status_code == 201
            a3 = await client.get(f"/api/workspaces/{ws_id}/analytics", headers=headers)
            assert a3.status_code == 200
            assert a3.json()["tasks"]["open"] == 1
    finally:
        app.dependency_overrides.clear()
        await cache.clear()
        await engine.dispose()
