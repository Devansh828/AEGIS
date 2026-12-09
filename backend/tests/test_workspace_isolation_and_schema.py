from __future__ import annotations

import asyncio
import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

# Ensure an isolated SQLite test database before importing app.database
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"

from app.config import get_settings

get_settings.cache_clear()

import app.database as app_db
from app.api.auth import create_access_token
from app.main import app
from app.models.finding import Finding
from app.models.scan import Scan
from app.models.user import User
from app.models.workspace import Workspace, WorkspaceMember
from app.services import history_service


@pytest.fixture(autouse=True)
def _isolated_db(tmp_path):
    """Use a fresh SQLite DB per test and clean up afterwards."""
    db_file = tmp_path / "test_ws.db"
    test_url = f"sqlite+aiosqlite:///{db_file}"

    engine = create_async_engine(test_url, connect_args={"check_same_thread": False})
    session_local = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
        autocommit=False,
    )

    orig_engine = app_db.engine
    orig_session_local = app_db.AsyncSessionLocal
    app_db.engine = engine
    app_db.AsyncSessionLocal = session_local

    async def override_get_db():
        async with session_local() as session:
            try:
                yield session
            finally:
                await session.close()

    app.dependency_overrides[app_db.get_db] = override_get_db

    asyncio.run(app_db.init_db())

    yield session_local

    app.dependency_overrides.clear()
    app_db.engine = orig_engine
    app_db.AsyncSessionLocal = orig_session_local
    asyncio.run(engine.dispose())


def test_init_db_creates_redesigned_eleven_tables(_isolated_db):
    async def fetch_tables() -> set[str]:
        async with _isolated_db() as session:
            res = await session.execute(
                text("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
            )
            return {row[0] for row in res.fetchall()}

    tables = asyncio.run(fetch_tables())
    assert tables == {
        "users",
        "workspaces",
        "workspace_members",
        "workspace_projects",
        "workspace_apis",
        "scheduled_scans",
        "scans",
        "findings",
        "workspace_incidents",
        "workspace_tasks",
        "workspace_messages",
    }
    assert {
        "scheduled_scan_executions",
        "workspace_key_envelopes",
        "workspace_notifications",
        "workspace_security_policies",
    }.isdisjoint(tables)


def test_scan_history_strict_workspace_vs_personal_isolation(_isolated_db):
    user_id = str(uuid.uuid4())
    ws_a = str(uuid.uuid4())
    ws_b = str(uuid.uuid4())

    async def run():
        async with _isolated_db() as session:
            session.add_all([
                Scan(id=str(uuid.uuid4()), url="https://personal.example.com", hostname="personal.example.com", status="completed", user_id=user_id, workspace_id=None),
                Scan(id=str(uuid.uuid4()), url="https://wsa.example.com", hostname="wsa.example.com", status="completed", user_id=user_id, workspace_id=ws_a),
                Scan(id=str(uuid.uuid4()), url="https://wsb.example.com", hostname="wsb.example.com", status="completed", user_id=user_id, workspace_id=ws_b),
            ])
            await session.commit()

            personal_res = await history_service.list_scans(session, scope="my", user_id=user_id, workspace_id=None)
            assert personal_res.total == 1
            assert [s.hostname for s in personal_res.scans] == ["personal.example.com"]

            wsa_res = await history_service.list_scans(session, scope="workspace", user_id=user_id, workspace_id=ws_a)
            assert wsa_res.total == 1
            assert [s.hostname for s in wsa_res.scans] == ["wsa.example.com"]

            none_res = await history_service.list_scans(session, scope="workspace", user_id=user_id, workspace_id=None)
            assert none_res.total == 0
            assert none_res.scans == []

    asyncio.run(run())


def test_workspace_apis_and_analytics_with_lean_schema(_isolated_db):
    user1_id = str(uuid.uuid4())
    ws_id = str(uuid.uuid4())
    scan_id = str(uuid.uuid4())

    async def seed():
        async with _isolated_db() as session:
            session.add_all([
                User(id=user1_id, email="alice@example.com", full_name="Alice", provider="local"),
                Workspace(id=ws_id, name="LeanOps", slug="lean-ops", owner_id=user1_id),
                WorkspaceMember(id=str(uuid.uuid4()), workspace_id=ws_id, user_id=user1_id, email="alice@example.com", role="owner", status="active"),
                Scan(id=scan_id, url="https://api.example.com", hostname="api.example.com", status="completed", assessment_score=92.0, assessment_coverage=100.0, user_id=user1_id, workspace_id=ws_id),
                Finding(id=str(uuid.uuid4()), scan_id=scan_id, title="Missing HSTS", category="headers", severity="high", confidence="confirmed", status="fail"),
            ])
            await session.commit()

    asyncio.run(seed())
    token1 = create_access_token(user1_id, "alice@example.com")

    with TestClient(app) as client:
        # Register an API in workspace_apis
        create_api_resp = client.post(
            f"/api/workspaces/{ws_id}/apis",
            headers={"Authorization": f"Bearer {token1}"},
            json={
                "name": "Payments Gateway",
                "base_url": "https://api.example.com",
                "environment": "production",
                "project_name": "Core Billing",
                "category": "Payment API",
            },
        )
        assert create_api_resp.status_code == 201
        api_id = create_api_resp.json()["id"]

        list_apis_resp = client.get(
            f"/api/workspaces/{ws_id}/apis",
            headers={"Authorization": f"Bearer {token1}"},
        )
        assert list_apis_resp.status_code == 200
        assert len(list_apis_resp.json()) == 1
        assert list_apis_resp.json()[0]["project_name"] == "Core Billing"

        # Verify lean analytics endpoint aggregates the 6 core tables cleanly
        analytics_resp = client.get(
            f"/api/workspaces/{ws_id}/analytics",
            headers={"Authorization": f"Bearer {token1}"},
        )
        assert analytics_resp.status_code == 200
        adata = analytics_resp.json()
        assert adata["apis"]["total"] == 1
        assert adata["scans"]["total"] == 1
        assert adata["scans"]["completed"] == 1
        assert adata["scans"]["average_score"] == 92.0
        assert adata["findings"]["total"] == 1
        assert adata["findings"]["by_severity"] == {"high": 1}

        # Archive API
        del_resp = client.delete(
            f"/api/workspaces/{ws_id}/apis/{api_id}",
            headers={"Authorization": f"Bearer {token1}"},
        )
        assert del_resp.status_code == 200
        assert del_resp.json()["status"] == "archived"
