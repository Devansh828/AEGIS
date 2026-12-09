import uuid
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app import database as app_db
from app.api.auth import create_access_token
from app.database import get_db
from app.main import app
from app.models.scan import Scan
from app.models.user import User
from app.models.workspace import WorkspaceMember


@pytest.fixture
def collab_db(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'collab.db'}")
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    monkeypatch.setattr(app_db, "engine", engine)
    monkeypatch.setattr(app_db, "AsyncSessionLocal", session_factory)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    import asyncio
    asyncio.run(app_db.init_db())

    yield session_factory

    app.dependency_overrides.clear()
    asyncio.run(engine.dispose())


@pytest.mark.asyncio
async def test_invitations_projects_apis_incidents_tasks_analytics_and_e2ee(collab_db, monkeypatch):
    monkeypatch.setattr(
        "app.api.schedule_routes.resolve_and_validate",
        lambda url: (url, "93.184.216.34"),
    )
    owner_id = str(uuid.uuid4())
    analyst_id = str(uuid.uuid4())
    outsider_id = str(uuid.uuid4())

    async with collab_db() as db:
        db.add_all(
            [
                User(id=owner_id, email="owner@aegis.test", full_name="Owner One"),
                User(id=analyst_id, email="analyst@aegis.test", full_name="Analyst Two"),
                User(id=outsider_id, email="outsider@aegis.test", full_name="Outsider"),
            ]
        )
        await db.commit()

    owner_headers = {"Authorization": f"Bearer {create_access_token(owner_id, 'owner@aegis.test')}"}
    analyst_headers = {"Authorization": f"Bearer {create_access_token(analyst_id, 'analyst@aegis.test')}"}

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Create workspace
        ws_resp = await client.post("/api/workspaces", json={"name": "Redesign Ops"}, headers=owner_headers)
        assert ws_resp.status_code == 201
        ws_id = ws_resp.json()["id"]

        # 2. Invite analyst -> status='invited', visible in /invitations, hidden until accepted
        inv_resp = await client.post(
            f"/api/workspaces/{ws_id}/members",
            json={"email": "analyst@aegis.test", "role": "security_analyst"},
            headers=owner_headers,
        )
        assert inv_resp.status_code == 201
        assert inv_resp.json()["status"] == "invited"
        inv_id = inv_resp.json()["id"]

        before_ws = await client.get("/api/workspaces", headers=analyst_headers)
        assert before_ws.status_code == 200
        assert before_ws.json() == []

        inbox = await client.get("/api/workspaces/invitations", headers=analyst_headers)
        assert inbox.status_code == 200
        assert len(inbox.json()) == 1
        assert inbox.json()[0]["id"] == inv_id

        accept = await client.post(f"/api/workspaces/invitations/{inv_id}/accept", headers=analyst_headers)
        assert accept.status_code == 200
        assert accept.json()["status"] == "accepted"

        after_ws = await client.get("/api/workspaces", headers=analyst_headers)
        assert len(after_ws.json()) == 1

        # 3. Create Project & register linked API + update API
        proj = await client.post(
            f"/api/workspaces/{ws_id}/projects",
            json={"name": "Checkout Core", "description": "Payments microservices"},
            headers=owner_headers,
        )
        assert proj.status_code == 201
        proj_id = proj.json()["id"]

        api_reg = await client.post(
            f"/api/workspaces/{ws_id}/apis",
            json={
                "name": "Orders Edge",
                "base_url": "https://orders.example.com",
                "environment": "production",
                "project_id": proj_id,
                "provider": "Internal",
            },
            headers=owner_headers,
        )
        assert api_reg.status_code == 201
        api_id = api_reg.json()["id"]
        assert api_reg.json()["project_id"] == proj_id
        assert api_reg.json()["project_name"] == "Checkout Core"

        api_patch = await client.patch(
            f"/api/workspaces/{ws_id}/apis/{api_id}",
            json={"environment": "staging", "name": "Orders Staging"},
            headers=owner_headers,
        )
        assert api_patch.status_code == 200
        assert api_patch.json()["environment"] == "staging"

        # 4. Incidents + persistent investigation comments
        inc = await client.post(
            f"/api/workspaces/{ws_id}/incidents",
            json={"title": "Missing HSTS header", "severity": "high", "api_id": api_id},
            headers=analyst_headers,
        )
        assert inc.status_code == 201
        inc_id = inc.json()["id"]

        comment = await client.post(
            f"/api/workspaces/{ws_id}/incidents/{inc_id}/comments",
            json={"body": "Verified TLS termination proxy config."},
            headers=owner_headers,
        )
        assert comment.status_code == 201
        assert len(comment.json()["comments"]) == 1
        assert comment.json()["comments"][0]["body"] == "Verified TLS termination proxy config."

        # 5. Tasks CRUD
        task = await client.post(
            f"/api/workspaces/{ws_id}/tasks",
            json={
                "title": "Enable HSTS preload",
                "priority": "high",
                "assigned_to": analyst_id,
                "assigned_email": "analyst@aegis.test",
            },
            headers=owner_headers,
        )
        assert task.status_code == 201
        task_id = task.json()["id"]

        task_upd = await client.patch(
            f"/api/workspaces/{ws_id}/tasks/{task_id}",
            json={"status": "in_progress"},
            headers=analyst_headers,
        )
        assert task_upd.status_code == 200
        assert task_upd.json()["status"] == "in_progress"

        # 6. Schedule CRUD (backed by ScheduledScan + Scan)
        sched = await client.post(
            "/api/scheduled-scans",
            json={
                "workspace_id": ws_id,
                "api_id": api_id,
                "name": "Daily Orders Check",
                "url": "https://orders.example.com",
                "cadence": "daily",
                "local_time": "03:00",
                "timezone_name": "UTC",
            },
            headers=owner_headers,
        )
        assert sched.status_code in (200, 201)
        sched_id = sched.json()["id"]

        # Seed a scan tied to this schedule to verify /executions + analytics aggregation
        async with collab_db() as db:
            db.add(
                Scan(
                    id=str(uuid.uuid4()),
                    url="https://orders.example.com",
                    hostname="orders.example.com",
                    status="completed",
                    assessment_score=88.0,
                    assessment_coverage=95.0,
                    workspace_id=ws_id,
                    user_id=owner_id,
                    schedule_id=sched_id,
                    scheduled_for=datetime.now(timezone.utc),
                )
            )
            await db.commit()

        execs = await client.get(f"/api/scheduled-scans/{sched_id}/executions", headers=analyst_headers)
        assert execs.status_code == 200
        assert len(execs.json()) == 1
        assert execs.json()[0]["status"] == "completed"

        # 7. Analytics includes tasks, incidents, scans, and policy evaluation
        analytics = await client.get(f"/api/workspaces/{ws_id}/analytics", headers=analyst_headers)
        assert analytics.status_code == 200
        a_json = analytics.json()
        assert a_json["apis"]["total"] == 1
        assert a_json["scans"]["total"] == 1
        assert a_json["automation"]["scheduled_runs"] == 1
        assert a_json["incidents"]["open"] == 1
        assert a_json["tasks"]["open"] == 1

        # 8. E2EE identity & key envelopes stored inside WorkspaceMember.key_envelopes
        me1 = await client.put(
            "/api/workspaces/e2ee/me",
            json={"public_key": '{"kty":"EC","crv":"P-256","x":"o1","y":"o2"}', "encrypted_backup": '{"v":1}'},
            headers=owner_headers,
        )
        assert me1.status_code == 200
        me2 = await client.put(
            "/api/workspaces/e2ee/me",
            json={"public_key": '{"kty":"EC","crv":"P-256","x":"a1","y":"a2"}'},
            headers=analyst_headers,
        )
        assert me2.status_code == 200

        upload_keys = await client.post(
            f"/api/workspaces/{ws_id}/e2ee/keys",
            json={
                "key_version": 1,
                "envelopes": [
                    {
                        "user_id": analyst_id,
                        "sender_public_key": '{"kty":"EC","crv":"P-256","x":"o1","y":"o2"}',
                        "wrapped_key": "ZmFrZS13cmFwcGVkLWtleQ==",
                        "iv": "ZmFrZS1pdg==",
                    }
                ],
            },
            headers=owner_headers,
        )
        assert upload_keys.status_code == 201

        async with collab_db() as db:
            analyst_member = (
                await db.execute(
                    select(WorkspaceMember).where(
                        WorkspaceMember.workspace_id == ws_id,
                        WorkspaceMember.user_id == analyst_id,
                    )
                )
            ).scalar_one()
            assert len(analyst_member.key_envelopes) == 1
            assert analyst_member.key_envelopes[0]["wrapped_key"] == "ZmFrZS13cmFwcGVkLWtleQ=="

        analyst_keys = await client.get(f"/api/workspaces/{ws_id}/e2ee/keys", headers=analyst_headers)
        assert analyst_keys.status_code == 200
        assert analyst_keys.json()["latest_key_version"] == 1
        assert len(analyst_keys.json()["envelopes"]) == 1


def test_workspace_websocket_chat_roundtrip(collab_db):
    import asyncio

    user_id = str(uuid.uuid4())

    async def seed():
        async with collab_db() as db:
            db.add(User(id=user_id, email="chat@aegis.test", full_name="Chat Lead"))
            await db.commit()

    asyncio.run(seed())
    token = create_access_token(user_id, "chat@aegis.test")
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as client:
        ws_resp = client.post("/api/workspaces", json={"name": "Briefing WS"}, headers=headers)
        assert ws_resp.status_code == 201
        ws_id = ws_resp.json()["id"]

        with client.websocket_connect(f"/api/workspaces/{ws_id}/ws?token={token}") as ws:
            first = ws.receive_json()
            second = ws.receive_json()
            assert {first["type"], second["type"]} == {"presence", "connected"}

            ws.send_json({"type": "message", "content": "Triage started", "client_temp_id": "t1"})
            broadcast = ws.receive_json()
            assert broadcast["type"] == "message"
            assert broadcast["client_temp_id"] == "t1"
            assert broadcast["message"]["content"] == "Triage started"
            msg_id = broadcast["message"]["id"]

            ws.send_json({"type": "delete", "message_id": msg_id})
            deleted = ws.receive_json()
            assert deleted["type"] == "message_deleted"
            assert deleted["message_id"] == msg_id
