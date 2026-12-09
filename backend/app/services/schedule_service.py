"""Persistent lease-based scheduler for workspace scans backed directly by Scan records."""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import asyncpg
from sqlalchemy import or_, select, update
from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError

from app import database as app_db
from app.models.scan import Scan
from app.models.scheduled_scan import ScheduledScan
from app.models.workspace import Workspace, WorkspaceApi, WorkspaceMember
from app.security.url_validation import resolve_and_validate
from app.security.workspace_authorization import Permission, ROLE_PERMISSIONS
from app.services.scan_service import run_scan
from app.services.schedule_logic import next_occurrence

logger = logging.getLogger(__name__)
_active: set[asyncio.Task] = set()
_POLL_INTERVAL_SECONDS = 15
_MAX_BACKOFF_SECONDS = 300


def _is_transient_db_error(exc: BaseException) -> bool:
    """Return True for network, DNS, or closed-connection database errors."""
    seen: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        if isinstance(
            cur,
            (
                OSError,
                TimeoutError,
                OperationalError,
                InterfaceError,
                asyncpg.PostgresConnectionError,
                asyncpg.InterfaceError,
            ),
        ):
            return True
        if isinstance(cur, DBAPIError) and cur.connection_invalidated:
            return True
        cur = cur.__cause__ or getattr(cur, "orig", None)
    return False


async def _execute(schedule_id: str, scan_id: str) -> None:
    try:
        async with app_db.AsyncSessionLocal() as db:
            row = (await db.execute(select(ScheduledScan).where(ScheduledScan.id == schedule_id))).scalar_one_or_none()
            scan = (await db.execute(select(Scan).where(Scan.id == scan_id))).scalar_one_or_none()
            if not row or not scan:
                return

            api_row = (
                await db.execute(
                    select(WorkspaceApi).where(
                        WorkspaceApi.id == row.api_id,
                        WorkspaceApi.workspace_id == row.workspace_id,
                    )
                )
            ).scalar_one_or_none()
            if not api_row or api_row.status != "active":
                raise RuntimeError("The registered API is no longer active.")

            scheduled_origin = urlparse(row.url)
            api_origin = urlparse(api_row.base_url)
            if (scheduled_origin.scheme, scheduled_origin.hostname, scheduled_origin.port) != (
                api_origin.scheme,
                api_origin.hostname,
                api_origin.port,
            ):
                raise RuntimeError("The scheduled target no longer matches the registered API origin.")

            ws = (await db.execute(select(Workspace).where(Workspace.id == row.workspace_id))).scalar_one_or_none()
            if not ws:
                raise RuntimeError("Workspace no longer exists.")
            if ws.owner_id != row.created_by:
                member = (
                    await db.execute(
                        select(WorkspaceMember).where(
                            WorkspaceMember.workspace_id == row.workspace_id,
                            WorkspaceMember.user_id == row.created_by,
                            WorkspaceMember.status == "active",
                        )
                    )
                ).scalar_one_or_none()
                if not member or Permission.RUN_SCAN not in ROLE_PERMISSIONS.get(member.role, frozenset()):
                    raise RuntimeError("The schedule creator no longer has permission to run workspace scans.")

            target, _ = resolve_and_validate(row.url)
            await db.commit()

            await run_scan(scan_id, target, db)

            current = (await db.execute(select(Scan).where(Scan.id == scan_id))).scalar_one_or_none()
            schedule = (await db.execute(select(ScheduledScan).where(ScheduledScan.id == schedule_id))).scalar_one_or_none()
            if current and current.status == "failed" and current.execution_attempts < 3 and schedule and schedule.enabled:
                current.execution_attempts += 1
                current.status = "pending"
                current.error_message = None
                schedule.lease_until = datetime.now(timezone.utc) + timedelta(minutes=20)
                retry_delay = 30 * (2 ** (current.execution_attempts - 2))
                await db.commit()
                await asyncio.sleep(retry_delay)
                start_execution(schedule_id, scan_id)
                return

            now = datetime.now(timezone.utc)
            if schedule:
                schedule.last_run_at = now
                schedule.lease_until = None
            await db.commit()
    except Exception as exc:
        logger.exception("Scheduled scan execution failed for %s", schedule_id)
        async with app_db.AsyncSessionLocal() as db:
            now = datetime.now(timezone.utc)
            scan = (await db.execute(select(Scan).where(Scan.id == scan_id))).scalar_one_or_none()
            schedule = (await db.execute(select(ScheduledScan).where(ScheduledScan.id == schedule_id))).scalar_one_or_none()
            if scan:
                scan.status = "failed"
                scan.error_message = str(exc)[:2000]
                scan.completed_at = now
            if schedule:
                schedule.last_run_at = now
                schedule.lease_until = None
            await db.commit()


async def _claim_one(now: datetime) -> tuple[str, str] | None:
    async with app_db.AsyncSessionLocal() as db:
        candidates = (
            await db.execute(
                select(ScheduledScan)
                .where(
                    ScheduledScan.enabled.is_(True),
                    or_(ScheduledScan.next_run_at <= now, ScheduledScan.lease_until <= now),
                )
                .order_by(ScheduledScan.next_run_at)
                .limit(10)
            )
        ).scalars().all()
        for candidate in candidates:
            old_lease = candidate.lease_until
            claimed = await db.execute(
                update(ScheduledScan)
                .where(
                    ScheduledScan.id == candidate.id,
                    ScheduledScan.enabled.is_(True),
                    or_(ScheduledScan.next_run_at <= now, ScheduledScan.lease_until <= now),
                )
                .values(lease_until=now + timedelta(minutes=20))
                .execution_options(synchronize_session=False)
            )
            if claimed.rowcount != 1:
                continue

            running = (
                (
                    await db.execute(
                        select(Scan)
                        .where(
                            Scan.schedule_id == candidate.id,
                            Scan.status.in_(["pending", "running"]),
                        )
                        .order_by(Scan.started_at.desc())
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if old_lease
                else None
            )
            if running and running.execution_attempts < 3:
                running.execution_attempts += 1
                await db.commit()
                return candidate.id, running.id
            if running:
                running.status = "failed"
                running.error_message = "Retry limit reached after the scheduler lease expired."
                running.completed_at = now

            scheduled_for = candidate.next_run_at
            scan_id = str(uuid.uuid4())
            candidate.next_run_at = next_occurrence(candidate, scheduled_for)
            parsed = urlparse(candidate.url)
            db.add(
                Scan(
                    id=scan_id,
                    url=candidate.url,
                    hostname=parsed.hostname or candidate.url,
                    status="pending",
                    user_id=candidate.created_by,
                    workspace_id=candidate.workspace_id,
                    schedule_id=candidate.id,
                    scheduled_for=scheduled_for,
                    execution_attempts=1,
                )
            )
            await db.commit()
            return candidate.id, scan_id
        return None


async def scheduler_loop() -> None:
    consecutive_failures = 0
    while True:
        delay = _POLL_INTERVAL_SECONDS
        try:
            now = datetime.now(timezone.utc)
            while len(_active) < 10:
                claim = await _claim_one(now)
                if not claim:
                    break
                start_execution(*claim)
            consecutive_failures = 0
        except Exception as exc:
            if _is_transient_db_error(exc):
                consecutive_failures += 1
                delay = min(
                    _MAX_BACKOFF_SECONDS,
                    _POLL_INTERVAL_SECONDS * (2 ** min(consecutive_failures - 1, 5)),
                )
                logger.warning(
                    "Persistent schedule polling paused after transient database/network error (retry in %ss): %s",
                    delay,
                    exc,
                )
            else:
                consecutive_failures = 0
                logger.exception("Persistent schedule polling failed")
        await asyncio.sleep(delay)


def has_capacity() -> bool:
    return len(_active) < 10


def start_execution(schedule_id: str, scan_id: str) -> None:
    if not has_capacity():
        raise RuntimeError("The scheduled scan concurrency limit has been reached.")
    task = asyncio.create_task(_execute(schedule_id, scan_id))
    _active.add(task)
    task.add_done_callback(_active.discard)


async def stop_active_executions() -> None:
    tasks = list(_active)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
