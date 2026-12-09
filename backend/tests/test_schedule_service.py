import socket
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app import database as app_db
from app.models.scan import Scan
from app.models.scheduled_scan import ScheduledScan
from app.models.user import User
from app.models.workspace import Workspace, WorkspaceApi
from app.services.schedule_logic import next_occurrence
from app.services.schedule_service import _claim_one, _is_transient_db_error


def test_next_occurrence_recurrence_and_timezone():
    sched_interval = type("S", (), {"cadence": "interval", "interval_minutes": 30, "timezone_name": "UTC", "local_time": "02:00", "weekday": None})()
    now = datetime(2026, 5, 1, 10, 0, tzinfo=timezone.utc)
    assert next_occurrence(sched_interval, now) == now + timedelta(minutes=30)

    sched_daily = type("S", (), {"cadence": "daily", "interval_minutes": None, "timezone_name": "Asia/Kolkata", "local_time": "09:30", "weekday": None})()
    nxt = next_occurrence(sched_daily, now)
    assert nxt > now
    assert nxt.tzinfo == timezone.utc

    sched_weekly = type("S", (), {"cadence": "weekly", "interval_minutes": None, "timezone_name": "UTC", "local_time": "08:00", "weekday": 4})()
    nxt_w = next_occurrence(sched_weekly, now)
    assert nxt_w > now
    assert nxt_w.weekday() == 4


def test_is_transient_db_error():
    assert _is_transient_db_error(socket.gaierror(11001, "DNS error")) is True
    assert _is_transient_db_error(ValueError("bad input")) is False


@pytest.mark.asyncio
async def test_claim_one_creates_scan_and_enforces_unique_slot(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'sched.db'}")
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(app_db, "engine", engine)
    monkeypatch.setattr(app_db, "AsyncSessionLocal", session_factory)

    await app_db.init_db()

    user_id = str(uuid.uuid4())
    ws_id = str(uuid.uuid4())
    api_id = str(uuid.uuid4())
    sched_id = str(uuid.uuid4())
    due_at = datetime(2026, 5, 1, 12, 0, tzinfo=timezone.utc)

    async with session_factory() as db:
        db.add(User(id=user_id, email="sched@example.com"))
        db.add(Workspace(id=ws_id, name="Auto", slug="auto", owner_id=user_id))
        db.add(WorkspaceApi(id=api_id, workspace_id=ws_id, name="Gateway", base_url="https://api.example.com"))
        db.add(
            ScheduledScan(
                id=sched_id,
                workspace_id=ws_id,
                api_id=api_id,
                created_by=user_id,
                name="Nightly check",
                url="https://api.example.com",
                cadence="daily",
                local_time="12:00",
                timezone_name="UTC",
                enabled=True,
                next_run_at=due_at,
            )
        )
        await db.commit()

    claimed = await _claim_one(due_at + timedelta(seconds=10))
    assert claimed is not None
    claimed_sched_id, scan_id = claimed
    assert claimed_sched_id == sched_id

    async with session_factory() as db:
        scan = (await db.execute(select(Scan).where(Scan.id == scan_id))).scalar_one()
        assert scan.schedule_id == sched_id
        assert scan.workspace_id == ws_id
        assert scan.status == "pending"

        # Attempting to insert a duplicate Scan for the same (schedule_id, scheduled_for) slot violates uq_scans_schedule_slot
        db.add(
            Scan(
                id=str(uuid.uuid4()),
                url="https://api.example.com",
                hostname="api.example.com",
                status="pending",
                workspace_id=ws_id,
                schedule_id=sched_id,
                scheduled_for=scan.scheduled_for,
            )
        )
        with pytest.raises(IntegrityError):
            await db.commit()
        await db.rollback()

    await engine.dispose()
