"""Workspace membership lookup and centralized permission checks with caching."""
from __future__ import annotations

from enum import Enum
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import database as app_db
from app.api.auth import UserContext
from app.config import get_settings
from app.models.scan import Scan
from app.models.workspace import Workspace, WorkspaceMember
from app.services.cache_service import cache


class Permission(str, Enum):
    VIEW = "workspace.view"
    RUN_SCAN = "scan.run"
    MANAGE_MEMBERS = "members.manage"
    MANAGE_POLICIES = "policies.manage"
    ACCEPT_RISK = "risk.accept"
    APPROVE = "approvals.decide"
    MANAGE_INTEGRATIONS = "integrations.manage"
    EXPORT_REPORTS = "reports.export"
    VIEW_AUDIT = "audit.view"
    MANAGE_WORKSPACE = "workspace.manage"


ROLE_PERMISSIONS: dict[str, frozenset[Permission]] = {
    "owner": frozenset(Permission),
    "admin": frozenset({
        Permission.VIEW, Permission.RUN_SCAN, Permission.MANAGE_MEMBERS,
        Permission.MANAGE_POLICIES, Permission.ACCEPT_RISK, Permission.APPROVE,
        Permission.MANAGE_INTEGRATIONS, Permission.EXPORT_REPORTS,
        Permission.VIEW_AUDIT, Permission.MANAGE_WORKSPACE,
    }),
    "security_analyst": frozenset({
        Permission.VIEW, Permission.RUN_SCAN, Permission.ACCEPT_RISK,
        Permission.EXPORT_REPORTS,
    }),
    "member": frozenset({Permission.VIEW, Permission.RUN_SCAN, Permission.EXPORT_REPORTS}),
    "developer": frozenset({Permission.VIEW, Permission.RUN_SCAN}),
    "auditor": frozenset({Permission.VIEW, Permission.EXPORT_REPORTS, Permission.VIEW_AUDIT}),
    "viewer": frozenset({Permission.VIEW}),
}


async def _resolve_workspace_role(
    session: AsyncSession,
    normalized_workspace_id: str,
    user: UserContext,
) -> str:
    membership_filter = WorkspaceMember.user_id == user.id
    if user.email:
        membership_filter = or_(
            WorkspaceMember.user_id == user.id,
            (WorkspaceMember.user_id.is_(None)) & (WorkspaceMember.email == user.email.lower().strip()),
        )

    stmt = (
        select(Workspace.owner_id, WorkspaceMember)
        .outerjoin(
            WorkspaceMember,
            (WorkspaceMember.workspace_id == Workspace.id)
            & (WorkspaceMember.status == "active")
            & membership_filter,
        )
        .where(Workspace.id == normalized_workspace_id)
        .limit(1)
    )
    row = (await session.execute(stmt)).first()
    if not row:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    owner_id, member = row[0], row[1]
    if owner_id == user.id:
        return "owner"

    if member and member.user_id is None:
        member.user_id = user.id
        await session.commit()
    if not member:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You are not an active workspace member.")
    if member.role not in ROLE_PERMISSIONS:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Workspace role is not recognized.")
    return member.role


async def workspace_role(
    workspace_id: str,
    user: UserContext,
    db: AsyncSession | None = None,
) -> str:
    """Resolve owner or active member role using cache + single-query DB fallback."""
    try:
        normalized_workspace_id = str(UUID(workspace_id))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=404, detail="Workspace not found.") from exc

    cache_key = cache.rbac_key(normalized_workspace_id, user.id)
    cached_role = await cache.get_json(cache_key)
    if isinstance(cached_role, str) and cached_role in ROLE_PERMISSIONS:
        return cached_role

    if db is not None:
        role = await _resolve_workspace_role(db, normalized_workspace_id, user)
    else:
        async with app_db.AsyncSessionLocal() as session:
            role = await _resolve_workspace_role(session, normalized_workspace_id, user)

    await cache.set_json(cache_key, role, ttl_seconds=get_settings().rbac_cache_ttl_seconds)
    return role


async def require_workspace_permission(
    workspace_id: str,
    user: UserContext,
    permission: Permission,
    db: AsyncSession | None = None,
) -> str:
    role = await workspace_role(workspace_id, user, db=db)
    if permission not in ROLE_PERMISSIONS[role]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Your workspace role cannot perform this action.")
    return role


async def get_authorized_scan(
    scan_id: str,
    db: AsyncSession,
    user: UserContext | None,
    *,
    write: bool = False,
) -> Scan:
    """Load a scan only when the caller owns it or belongs to its workspace."""
    result = await db.execute(select(Scan).where(Scan.id == scan_id))
    scan = result.scalar_one_or_none()
    if scan is None:
        raise HTTPException(status_code=404, detail="Scan not found.")

    if scan.workspace_id:
        if user is None:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication is required for workspace scans.")
        await require_workspace_permission(
            scan.workspace_id,
            user,
            Permission.RUN_SCAN if write else Permission.VIEW,
            db=db,
        )
        return scan

    if scan.user_id:
        if user is None or scan.user_id != user.id:
            raise HTTPException(status_code=404, detail="Scan not found.")
        return scan

    return scan
