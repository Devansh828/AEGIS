"""
app/api/workspace_routes.py — Unified Workspace, Invitations, Projects, APIs, Incidents, Tasks, and E2EE WebSocket Chat endpoints.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import TokenVerificationError, UserContext, _verify_access_token, get_current_user
from app import database as app_db
from app.database import get_db
from app.models.user import User
from app.models.workspace import (
    Workspace,
    WorkspaceApi,
    WorkspaceIncident,
    WorkspaceMember,
    WorkspaceMessage,
    WorkspaceProject,
    WorkspaceTask,
)
from app.security.workspace_authorization import Permission, require_workspace_permission
from app.services.cache_service import cache
from app.services.ws_chat_manager import chat_manager

router = APIRouter(prefix="/workspaces", tags=["Workspaces"])


# ── Helpers ───────────────────────────────────────────────────────────────────

def _slugify(value: str, fallback: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug or f"{fallback}-{uuid.uuid4().hex[:6]}"


def _serialize_project(project: WorkspaceProject) -> dict[str, Any]:
    return {
        "id": project.id,
        "workspace_id": project.workspace_id,
        "name": project.name,
        "slug": project.slug,
        "description": project.description,
        "created_by": project.created_by,
        "status": project.status,
        "created_at": project.created_at.isoformat() if project.created_at else None,
        "updated_at": project.updated_at.isoformat() if project.updated_at else None,
    }


def _serialize_api(api_obj: WorkspaceApi) -> dict[str, Any]:
    return {
        "id": api_obj.id,
        "workspace_id": api_obj.workspace_id,
        "project_id": api_obj.project_id,
        "name": api_obj.name,
        "base_url": api_obj.base_url,
        "provider": api_obj.provider,
        "category": api_obj.category,
        "environment": api_obj.environment,
        "custom_environment": api_obj.custom_environment,
        "project_name": api_obj.project_name,
        "status": api_obj.status,
        "created_by": api_obj.created_by,
        "created_at": api_obj.created_at.isoformat() if api_obj.created_at else None,
        "updated_at": api_obj.updated_at.isoformat() if api_obj.updated_at else None,
    }


def _serialize_incident(inc: WorkspaceIncident) -> dict[str, Any]:
    return {
        "id": inc.id,
        "workspace_id": inc.workspace_id,
        "api_id": inc.api_id,
        "related_scan_id": inc.related_scan_id,
        "title": inc.title,
        "description": inc.description,
        "severity": inc.severity,
        "status": inc.status,
        "assigned_to": inc.assigned_to,
        "comments": list(inc.comments) if isinstance(inc.comments, list) else [],
        "resolution_notes": inc.resolution_notes,
        "created_by": inc.created_by,
        "resolved_at": inc.resolved_at.isoformat() if inc.resolved_at else None,
        "created_at": inc.created_at.isoformat() if inc.created_at else None,
        "updated_at": inc.updated_at.isoformat() if inc.updated_at else None,
    }


def _serialize_task(task: WorkspaceTask) -> dict[str, Any]:
    return {
        "id": task.id,
        "workspace_id": task.workspace_id,
        "title": task.title,
        "description": task.description,
        "status": task.status,
        "priority": task.priority,
        "assigned_to": task.assigned_to,
        "assigned_email": task.assigned_email,
        "created_by": task.created_by,
        "due_date": task.due_date.isoformat() if task.due_date else None,
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "updated_at": task.updated_at.isoformat() if task.updated_at else None,
    }


# ── Schemas ───────────────────────────────────────────────────────────────────

class WorkspaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    slug: Optional[str] = None
    description: Optional[str] = None


class WorkspaceOut(BaseModel):
    id: str
    name: str
    slug: str
    description: Optional[str] = None
    owner_id: str
    created_at: datetime
    role: str = "owner"

    model_config = {"from_attributes": True}


class MemberCreate(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    role: str = Field(default="security_analyst")


class MemberUpdate(BaseModel):
    role: str


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: Optional[str] = Field(default=None, max_length=2000)


class ProjectUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    description: Optional[str] = Field(default=None, max_length=2000)
    status: Optional[Literal["active", "archived"]] = None


class ApiCreate(BaseModel):
    name: str = Field(min_length=1, max_length=180)
    base_url: str = Field(min_length=8, max_length=2048)
    environment: Literal["development", "staging", "production", "custom"] = "development"
    custom_environment: Optional[str] = Field(default=None, max_length=80)
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    provider: Optional[str] = Field(default=None, max_length=120)
    category: Optional[str] = Field(default=None, max_length=64)


class ApiUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=180)
    base_url: Optional[str] = Field(default=None, min_length=8, max_length=2048)
    environment: Optional[Literal["development", "staging", "production", "custom"]] = None
    custom_environment: Optional[str] = Field(default=None, max_length=80)
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    provider: Optional[str] = Field(default=None, max_length=120)
    category: Optional[str] = Field(default=None, max_length=64)
    status: Optional[Literal["active", "archived"]] = None


class IncidentCreate(BaseModel):
    title: str = Field(min_length=1, max_length=240)
    description: Optional[str] = Field(default=None, max_length=10000)
    severity: Literal["info", "low", "medium", "high", "critical"] = "high"
    api_id: Optional[str] = None


class IncidentUpdate(BaseModel):
    status: Optional[
        Literal[
            "open",
            "acknowledged",
            "investigating",
            "remediation_in_progress",
            "resolved",
            "closed",
            "accepted_risk",
        ]
    ] = None
    severity: Optional[Literal["info", "low", "medium", "high", "critical"]] = None
    resolution_notes: Optional[str] = Field(default=None, max_length=4000)


class IncidentCommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=240)
    description: Optional[str] = Field(default=None, max_length=4000)
    priority: Literal["low", "medium", "high", "critical"] = "medium"
    assigned_to: Optional[str] = None
    assigned_email: Optional[str] = None
    due_date: Optional[datetime] = None


class TaskUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=240)
    description: Optional[str] = Field(default=None, max_length=4000)
    status: Optional[Literal["todo", "in_progress", "completed", "cancelled"]] = None
    priority: Optional[Literal["low", "medium", "high", "critical"]] = None
    assigned_to: Optional[str] = None
    assigned_email: Optional[str] = None
    due_date: Optional[datetime] = None


class E2EEIdentityUpdate(BaseModel):
    public_key: str = Field(min_length=10, max_length=8192)
    encrypted_backup: Optional[str] = Field(default=None, max_length=16384)


class KeyEnvelopeIn(BaseModel):
    user_id: str
    sender_public_key: str = Field(min_length=10, max_length=8192)
    wrapped_key: str = Field(min_length=8, max_length=4096)
    iv: str = Field(min_length=4, max_length=128)


class WorkspaceKeysUpload(BaseModel):
    key_version: int = Field(default=1, ge=1)
    envelopes: List[KeyEnvelopeIn] = Field(min_length=1)


class MessageCreate(BaseModel):
    content: str = Field(default="", max_length=4000)
    ciphertext: Optional[str] = Field(default=None, max_length=32768)
    iv: Optional[str] = Field(default=None, max_length=128)
    key_version: int = Field(default=1, ge=1)
    encryption_alg: Optional[str] = Field(default=None, max_length=32)
    is_encrypted: bool = False
    reply_to_id: Optional[str] = None


class MessageReadRequest(BaseModel):
    message_ids: List[str] = Field(default_factory=list)


# ── Workspace CRUD ────────────────────────────────────────────────────────────

@router.get("", response_model=List[WorkspaceOut])
async def list_user_workspaces(
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List all workspaces the authenticated user owns or belongs to."""
    cache_key = f"ws:list:{user.id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return [WorkspaceOut(**item) for item in cached]

    member_filter = WorkspaceMember.user_id == user.id
    if user.email:
        member_filter = or_(
            WorkspaceMember.user_id == user.id,
            (WorkspaceMember.user_id.is_(None)) & (WorkspaceMember.email == user.email.lower().strip()),
        )

    stmt = (
        select(Workspace, WorkspaceMember)
        .outerjoin(
            WorkspaceMember,
            (WorkspaceMember.workspace_id == Workspace.id)
            & (WorkspaceMember.status == "active")
            & member_filter,
        )
        .where(or_(Workspace.owner_id == user.id, WorkspaceMember.id.is_not(None)))
    )
    rows = (await db.execute(stmt)).all()

    results: list[WorkspaceOut] = []
    seen_ids: set[str] = set()
    linked_any = False
    for w, m in rows:
        if w.id in seen_ids:
            continue
        seen_ids.add(w.id)
        if m is not None and m.user_id is None:
            m.user_id = user.id
            linked_any = True
        role = "owner" if w.owner_id == user.id else (m.role if m else "viewer")
        results.append(
            WorkspaceOut(
                id=w.id,
                name=w.name,
                slug=w.slug,
                description=w.description,
                owner_id=w.owner_id,
                created_at=w.created_at,
                role=role,
            )
        )
    if linked_any:
        await db.commit()

    await cache.set_json(cache_key, [item.model_dump(mode="json") for item in results], ttl_seconds=60)
    return results


@router.post("", response_model=WorkspaceOut, status_code=status.HTTP_201_CREATED)
async def create_workspace(
    payload: WorkspaceCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Create a new workspace."""
    slug = _slugify(payload.slug or payload.name, "workspace")
    existing = await db.execute(select(Workspace).where(Workspace.slug == slug))
    if existing.scalar_one_or_none():
        slug = f"{slug}-{uuid.uuid4().hex[:4]}"

    workspace = Workspace(
        id=str(uuid.uuid4()),
        name=payload.name.strip(),
        slug=slug,
        description=payload.description.strip() if payload.description else None,
        owner_id=user.id,
        policies=[],
    )
    db.add(workspace)
    await db.flush()

    member = WorkspaceMember(
        id=str(uuid.uuid4()),
        workspace_id=workspace.id,
        user_id=user.id,
        email=(user.email or f"{user.id}@aegis.local").lower().strip(),
        role="owner",
        status="active",
        key_envelopes=[],
        joined_at=datetime.now(timezone.utc),
    )
    db.add(member)

    await db.commit()
    await db.refresh(workspace)
    await cache.delete(f"ws:list:{user.id}")

    return WorkspaceOut(
        id=workspace.id,
        name=workspace.name,
        slug=workspace.slug,
        description=workspace.description,
        owner_id=workspace.owner_id,
        created_at=workspace.created_at,
        role="owner",
    )


# ── Pending Invitations (static routes before /{workspace_id}) ────────────────

@router.get("/invitations")
async def list_my_invitations(
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List pending workspace invitations for the signed-in user."""
    email_clean = (user.email or "").lower().strip()
    cache_key = f"ws:invites:{user.id}:{email_clean}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    filters = [WorkspaceMember.user_id == user.id]
    if email_clean:
        filters.append(func.lower(WorkspaceMember.email) == email_clean)

    stmt = (
        select(WorkspaceMember, Workspace, User)
        .join(Workspace, WorkspaceMember.workspace_id == Workspace.id)
        .outerjoin(User, WorkspaceMember.invited_by == User.id)
        .where(or_(*filters), WorkspaceMember.status == "invited")
        .order_by(desc(WorkspaceMember.created_at))
    )
    rows = (await db.execute(stmt)).all()
    payload = [
        {
            "id": m.id,
            "workspace_id": m.workspace_id,
            "user_id": m.user_id,
            "email": m.email,
            "role": m.role,
            "status": m.status,
            "invited_by": m.invited_by,
            "joined_at": None,
            "created_at": m.created_at.isoformat() if m.created_at else None,
            "workspace_name": ws.name,
            "workspace_description": ws.description,
            "inviter_email": inviter.email if inviter else None,
        }
        for m, ws, inviter in rows
    ]
    await cache.set_json(cache_key, payload, ttl_seconds=45)
    return payload


@router.post("/invitations/{invitation_id}/accept")
async def accept_workspace_invitation(
    invitation_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    inv = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.id == invitation_id,
                WorkspaceMember.status == "invited",
            )
        )
    ).scalar_one_or_none()
    if not inv:
        raise HTTPException(status_code=404, detail="Invitation not found.")

    user_email = (user.email or "").lower().strip()
    if inv.user_id != user.id and (not user_email or inv.email.lower().strip() != user_email):
        raise HTTPException(status_code=403, detail="This invitation belongs to a different account.")

    inv.user_id = user.id
    inv.status = "active"
    inv.joined_at = datetime.now(timezone.utc)
    await db.commit()
    await cache.invalidate_workspace_caches(inv.workspace_id)
    await cache.invalidate_user_caches(user.id)
    return {"status": "accepted", "workspace_id": inv.workspace_id}


@router.post("/invitations/{invitation_id}/decline")
async def decline_workspace_invitation(
    invitation_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    inv = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.id == invitation_id,
                WorkspaceMember.status == "invited",
            )
        )
    ).scalar_one_or_none()
    if not inv:
        raise HTTPException(status_code=404, detail="Invitation not found.")

    user_email = (user.email or "").lower().strip()
    if inv.user_id != user.id and (not user_email or inv.email.lower().strip() != user_email):
        raise HTTPException(status_code=403, detail="This invitation belongs to a different account.")

    ws_id = inv.workspace_id
    await db.delete(inv)
    await db.commit()
    await cache.delete(f"ws:members:{ws_id}")
    await cache.delete_prefix("ws:invites:")
    return {"status": "declined"}


# ── E2EE Personal Identity (static routes before /{workspace_id}) ─────────────

@router.get("/e2ee/me")
async def get_my_e2ee_identity(
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    db_user = (await db.execute(select(User).where(User.id == user.id))).scalar_one_or_none()
    return {
        "public_key": db_user.e2ee_public_key if db_user else None,
        "encrypted_backup": db_user.e2ee_encrypted_backup if db_user else None,
    }


@router.put("/e2ee/me")
async def upsert_my_e2ee_identity(
    payload: E2EEIdentityUpdate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    db_user = (await db.execute(select(User).where(User.id == user.id))).scalar_one_or_none()
    if not db_user:
        db_user = User(
            id=user.id,
            email=user.email or f"{user.id}@aegis.local",
            full_name=user.email.split("@")[0] if user.email else "Operator",
            provider="local",
        )
        db.add(db_user)
    db_user.e2ee_public_key = payload.public_key
    if payload.encrypted_backup is not None:
        db_user.e2ee_encrypted_backup = payload.encrypted_backup
    await db.commit()
    await cache.delete_prefix("ws:e2ee_keys:")
    return {
        "public_key": db_user.e2ee_public_key,
        "has_backup": bool(db_user.e2ee_encrypted_backup),
    }


@router.delete("/{workspace_id}")
async def delete_workspace(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a workspace (owner only)."""
    role = await require_workspace_permission(workspace_id, user, Permission.MANAGE_WORKSPACE, db=db)
    if role != "owner":
        raise HTTPException(status_code=403, detail="Only the workspace owner can delete a workspace.")
    ws = (await db.execute(select(Workspace).where(Workspace.id == workspace_id))).scalar_one_or_none()
    if not ws:
        raise HTTPException(status_code=404, detail="Workspace not found.")
    await db.delete(ws)
    await db.commit()
    await cache.invalidate_workspace_caches(workspace_id)
    return {"status": "deleted"}


# ── Workspace Members ─────────────────────────────────────────────────────────

@router.get("/{workspace_id}/members")
async def list_workspace_members(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    cache_key = f"ws:members:{workspace_id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    result = await db.execute(
        select(WorkspaceMember).where(WorkspaceMember.workspace_id == workspace_id)
    )
    members = result.scalars().all()
    payload = [
        {
            "id": m.id,
            "workspace_id": m.workspace_id,
            "user_id": m.user_id,
            "email": m.email,
            "role": m.role,
            "status": m.status,
            "invited_by": m.invited_by,
            "joined_at": m.joined_at.isoformat() if m.joined_at else None,
            "created_at": m.created_at.isoformat() if m.created_at else None,
        }
        for m in members
    ]
    await cache.set_json(cache_key, payload, ttl_seconds=60)
    return payload


@router.post("/{workspace_id}/members", status_code=status.HTTP_201_CREATED)
async def invite_workspace_member(
    workspace_id: str,
    payload: MemberCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_MEMBERS, db=db)
    email_clean = payload.email.lower().strip()

    existing = await db.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.email == email_clean,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="This user is already a member or has a pending invite.")

    target_user = (await db.execute(select(User).where(User.email == email_clean))).scalar_one_or_none()

    new_member = WorkspaceMember(
        id=str(uuid.uuid4()),
        workspace_id=workspace_id,
        user_id=target_user.id if target_user else None,
        email=email_clean,
        role=payload.role,
        status="invited",
        invited_by=user.id,
        key_envelopes=[],
    )
    db.add(new_member)
    await db.commit()
    await db.refresh(new_member)
    await cache.delete(f"ws:members:{workspace_id}")
    await cache.delete_prefix("ws:invites:")
    return {
        "id": new_member.id,
        "workspace_id": new_member.workspace_id,
        "email": new_member.email,
        "role": new_member.role,
        "status": new_member.status,
    }


@router.patch("/{workspace_id}/members/{member_id}")
async def update_workspace_member(
    workspace_id: str,
    member_id: str,
    payload: MemberUpdate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_MEMBERS, db=db)
    member = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.id == member_id,
                WorkspaceMember.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not member:
        raise HTTPException(status_code=404, detail="Member not found.")
    if member.role == "owner":
        raise HTTPException(status_code=400, detail="Cannot reassign the workspace owner role.")

    member.role = payload.role
    await db.commit()
    await cache.invalidate_workspace_caches(workspace_id)
    return {"id": member.id, "role": member.role}


@router.delete("/{workspace_id}/members/{member_id}")
async def remove_workspace_member(
    workspace_id: str,
    member_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_MEMBERS, db=db)
    member = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.id == member_id,
                WorkspaceMember.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not member:
        raise HTTPException(status_code=404, detail="Member not found.")
    if member.role == "owner":
        raise HTTPException(status_code=400, detail="Cannot remove the workspace owner.")

    await db.delete(member)
    await db.commit()
    await cache.invalidate_workspace_caches(workspace_id)
    return {"status": "removed"}


# ── Workspace Projects ────────────────────────────────────────────────────────

@router.get("/{workspace_id}/projects")
async def list_workspace_projects(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    cache_key = f"ws:projects:{workspace_id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    rows = (
        await db.execute(
            select(WorkspaceProject)
            .where(WorkspaceProject.workspace_id == workspace_id)
            .order_by(desc(WorkspaceProject.created_at))
        )
    ).scalars().all()
    payload = [_serialize_project(p) for p in rows]
    await cache.set_json(cache_key, payload, ttl_seconds=60)
    return payload


@router.post("/{workspace_id}/projects", status_code=status.HTTP_201_CREATED)
async def create_workspace_project(
    workspace_id: str,
    payload: ProjectCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_INTEGRATIONS, db=db)
    name = payload.name.strip()
    slug = _slugify(name, "project")
    existing = (
        await db.execute(
            select(WorkspaceProject).where(
                WorkspaceProject.workspace_id == workspace_id,
                WorkspaceProject.slug == slug,
            )
        )
    ).scalar_one_or_none()
    if existing:
        slug = f"{slug}-{uuid.uuid4().hex[:4]}"

    project = WorkspaceProject(
        id=str(uuid.uuid4()),
        workspace_id=workspace_id,
        name=name,
        slug=slug,
        description=payload.description.strip() if payload.description else None,
        status="active",
        created_by=user.id,
    )
    db.add(project)
    await db.commit()
    await db.refresh(project)
    await cache.delete(f"ws:projects:{workspace_id}")
    return _serialize_project(project)


@router.patch("/{workspace_id}/projects/{project_id}")
async def update_workspace_project(
    workspace_id: str,
    project_id: str,
    payload: ProjectUpdate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_INTEGRATIONS, db=db)
    project = (
        await db.execute(
            select(WorkspaceProject).where(
                WorkspaceProject.id == project_id,
                WorkspaceProject.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found.")

    if payload.name is not None:
        project.name = payload.name.strip()
    if payload.description is not None:
        project.description = payload.description.strip() or None
    if payload.status is not None:
        project.status = payload.status

    await db.commit()
    await db.refresh(project)
    await cache.delete(f"ws:projects:{workspace_id}")
    return _serialize_project(project)


# ── Workspace APIs ────────────────────────────────────────────────────────────

@router.get("/{workspace_id}/apis")
async def list_workspace_apis(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    cache_key = f"ws:apis:{workspace_id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    result = await db.execute(
        select(WorkspaceApi)
        .where(
            WorkspaceApi.workspace_id == workspace_id,
            WorkspaceApi.status == "active",
        )
        .order_by(desc(WorkspaceApi.created_at))
    )
    payload = [_serialize_api(a) for a in result.scalars().all()]
    await cache.set_json(cache_key, payload, ttl_seconds=60)
    return payload


@router.post("/{workspace_id}/apis", status_code=status.HTTP_201_CREATED)
async def register_workspace_api(
    workspace_id: str,
    payload: ApiCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_INTEGRATIONS, db=db)
    resolved_project_name = payload.project_name.strip() if payload.project_name else None
    resolved_project_id: str | None = payload.project_id or None

    if resolved_project_id:
        project = (
            await db.execute(
                select(WorkspaceProject).where(
                    WorkspaceProject.id == resolved_project_id,
                    WorkspaceProject.workspace_id == workspace_id,
                )
            )
        ).scalar_one_or_none()
        if not project:
            raise HTTPException(status_code=404, detail="Selected project not found in this workspace.")
        if not resolved_project_name:
            resolved_project_name = project.name

    resolved_category: str | None = None
    if payload.category and payload.category.strip():
        try:
            from app.services.api_category_service import register_category_async
            resolved_category = await register_category_async(payload.category.strip())
        except ValueError:
            resolved_category = payload.category.strip()

    new_api = WorkspaceApi(
        id=str(uuid.uuid4()),
        workspace_id=workspace_id,
        project_id=resolved_project_id,
        name=payload.name.strip(),
        base_url=payload.base_url.strip(),
        provider=payload.provider.strip() if payload.provider else None,
        category=resolved_category,
        environment=payload.environment,
        custom_environment=payload.custom_environment.strip() if payload.environment == "custom" and payload.custom_environment else None,
        project_name=resolved_project_name,
        created_by=user.id,
    )
    db.add(new_api)
    await db.commit()
    await db.refresh(new_api)
    await cache.delete(f"ws:apis:{workspace_id}", "categories:all")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return _serialize_api(new_api)


@router.patch("/{workspace_id}/apis/{api_id}")
async def update_workspace_api(
    workspace_id: str,
    api_id: str,
    payload: ApiUpdate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_INTEGRATIONS, db=db)
    api_obj = (
        await db.execute(
            select(WorkspaceApi).where(
                WorkspaceApi.id == api_id,
                WorkspaceApi.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not api_obj:
        raise HTTPException(status_code=404, detail="API not found.")

    if payload.name is not None:
        api_obj.name = payload.name.strip()
    if payload.base_url is not None:
        api_obj.base_url = payload.base_url.strip()
    if payload.environment is not None:
        api_obj.environment = payload.environment
    if payload.custom_environment is not None:
        api_obj.custom_environment = payload.custom_environment.strip() or None
    if payload.project_id is not None:
        api_obj.project_id = payload.project_id or None
    if payload.project_name is not None:
        api_obj.project_name = payload.project_name.strip() or None
    if payload.provider is not None:
        api_obj.provider = payload.provider.strip() or None
    if payload.category is not None:
        raw_category = payload.category.strip()
        if not raw_category:
            api_obj.category = None
        else:
            try:
                from app.services.api_category_service import register_category_async
                api_obj.category = await register_category_async(raw_category)
            except ValueError:
                api_obj.category = raw_category
    if payload.status is not None:
        api_obj.status = payload.status

    await db.commit()
    await db.refresh(api_obj)
    await cache.delete(f"ws:apis:{workspace_id}", "categories:all")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return _serialize_api(api_obj)


@router.delete("/{workspace_id}/apis/{api_id}")
async def delete_workspace_api(
    workspace_id: str,
    api_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.MANAGE_INTEGRATIONS, db=db)
    api_obj = (
        await db.execute(
            select(WorkspaceApi).where(
                WorkspaceApi.id == api_id,
                WorkspaceApi.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not api_obj:
        raise HTTPException(status_code=404, detail="API not found.")

    api_obj.status = "archived"
    await db.commit()
    await cache.delete(f"ws:apis:{workspace_id}")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return {"status": "archived"}


# ── Workspace Incidents ───────────────────────────────────────────────────────

@router.get("/{workspace_id}/incidents")
async def list_workspace_incidents(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    cache_key = f"ws:incidents:{workspace_id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    result = await db.execute(
        select(WorkspaceIncident)
        .where(WorkspaceIncident.workspace_id == workspace_id)
        .order_by(desc(WorkspaceIncident.created_at))
    )
    payload = [_serialize_incident(inc) for inc in result.scalars().all()]
    await cache.set_json(cache_key, payload, ttl_seconds=45)
    return payload


@router.post("/{workspace_id}/incidents", status_code=status.HTTP_201_CREATED)
async def create_workspace_incident(
    workspace_id: str,
    payload: IncidentCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    inc = WorkspaceIncident(
        id=str(uuid.uuid4()),
        workspace_id=workspace_id,
        api_id=payload.api_id or None,
        title=payload.title.strip(),
        description=payload.description.strip() if payload.description else None,
        severity=payload.severity,
        status="open",
        comments=[],
        created_by=user.id,
    )
    db.add(inc)
    await db.commit()
    await db.refresh(inc)
    await cache.delete(f"ws:incidents:{workspace_id}")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return _serialize_incident(inc)


@router.patch("/{workspace_id}/incidents/{incident_id}")
async def update_workspace_incident(
    workspace_id: str,
    incident_id: str,
    payload: IncidentUpdate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    inc = (
        await db.execute(
            select(WorkspaceIncident).where(
                WorkspaceIncident.id == incident_id,
                WorkspaceIncident.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found.")

    if payload.status is not None:
        inc.status = payload.status
        if payload.status in {"resolved", "closed"}:
            inc.resolved_at = inc.resolved_at or datetime.now(timezone.utc)
        else:
            inc.resolved_at = None
    if payload.severity is not None:
        inc.severity = payload.severity
    if payload.resolution_notes is not None:
        inc.resolution_notes = payload.resolution_notes.strip() or None

    await db.commit()
    await db.refresh(inc)
    await cache.delete(f"ws:incidents:{workspace_id}")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return _serialize_incident(inc)


@router.post("/{workspace_id}/incidents/{incident_id}/comments", status_code=status.HTTP_201_CREATED)
async def add_workspace_incident_comment(
    workspace_id: str,
    incident_id: str,
    payload: IncidentCommentCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    inc = (
        await db.execute(
            select(WorkspaceIncident).where(
                WorkspaceIncident.id == incident_id,
                WorkspaceIncident.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found.")

    author_email, _ = await _resolve_sender_profile(db, user)
    existing_comments = list(inc.comments) if isinstance(inc.comments, list) else []
    new_comment = {
        "id": str(uuid.uuid4()),
        "author_id": user.id,
        "author_email": author_email,
        "body": payload.body.strip(),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    inc.comments = [*existing_comments, new_comment]
    await db.commit()
    await db.refresh(inc)
    await cache.delete(f"ws:incidents:{workspace_id}")
    return _serialize_incident(inc)


# ── Workspace Tasks ───────────────────────────────────────────────────────────

@router.get("/{workspace_id}/tasks")
async def list_workspace_tasks(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    cache_key = f"ws:tasks:{workspace_id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    rows = (
        await db.execute(
            select(WorkspaceTask)
            .where(WorkspaceTask.workspace_id == workspace_id)
            .order_by(desc(WorkspaceTask.created_at))
        )
    ).scalars().all()
    payload = [_serialize_task(t) for t in rows]
    await cache.set_json(cache_key, payload, ttl_seconds=45)
    return payload


@router.post("/{workspace_id}/tasks", status_code=status.HTTP_201_CREATED)
async def create_workspace_task(
    workspace_id: str,
    payload: TaskCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    task = WorkspaceTask(
        id=str(uuid.uuid4()),
        workspace_id=workspace_id,
        title=payload.title.strip(),
        description=payload.description.strip() if payload.description else None,
        status="todo",
        priority=payload.priority,
        assigned_to=payload.assigned_to or None,
        assigned_email=payload.assigned_email.lower().strip() if payload.assigned_email else None,
        created_by=user.id,
        due_date=payload.due_date,
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)
    await cache.delete(f"ws:tasks:{workspace_id}")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return _serialize_task(task)


@router.patch("/{workspace_id}/tasks/{task_id}")
async def update_workspace_task(
    workspace_id: str,
    task_id: str,
    payload: TaskUpdate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    task = (
        await db.execute(
            select(WorkspaceTask).where(
                WorkspaceTask.id == task_id,
                WorkspaceTask.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found.")

    if payload.title is not None:
        task.title = payload.title.strip()
    if payload.description is not None:
        task.description = payload.description.strip() or None
    if payload.status is not None:
        task.status = payload.status
    if payload.priority is not None:
        task.priority = payload.priority
    if payload.assigned_to is not None:
        task.assigned_to = payload.assigned_to or None
    if payload.assigned_email is not None:
        task.assigned_email = payload.assigned_email.lower().strip() or None
    if payload.due_date is not None:
        task.due_date = payload.due_date

    await db.commit()
    await db.refresh(task)
    await cache.delete(f"ws:tasks:{workspace_id}")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return _serialize_task(task)


@router.delete("/{workspace_id}/tasks/{task_id}")
async def delete_workspace_task(
    workspace_id: str,
    task_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    role = await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    task = (
        await db.execute(
            select(WorkspaceTask).where(
                WorkspaceTask.id == task_id,
                WorkspaceTask.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found.")
    if task.created_by != user.id and role not in {"owner", "admin"}:
        raise HTTPException(status_code=403, detail="Only the task creator or a workspace admin can delete this task.")

    await db.delete(task)
    await db.commit()
    await cache.delete(f"ws:tasks:{workspace_id}")
    await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    return {"status": "deleted", "id": task_id}


# ── Real-Time Workspace Chat & E2EE (member envelopes + WebSocket) ────────────

def _parse_id_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x) for x in parsed]
    except Exception:
        pass
    return []


def _serialize_message(msg: WorkspaceMessage) -> dict[str, Any]:
    return {
        "id": msg.id,
        "workspace_id": msg.workspace_id,
        "sender_id": msg.sender_id,
        "sender_email": msg.sender_email,
        "sender_name": msg.sender_name,
        "content": "" if msg.is_encrypted else msg.content,
        "ciphertext": msg.ciphertext,
        "iv": msg.iv,
        "key_version": msg.key_version or 1,
        "encryption_alg": msg.encryption_alg,
        "is_encrypted": bool(msg.is_encrypted),
        "reply_to_id": msg.reply_to_id,
        "reply_preview": None if msg.is_encrypted else msg.reply_preview,
        "reply_sender_name": None if msg.is_encrypted else msg.reply_sender_name,
        "delivered_to": _parse_id_list(msg.delivered_to),
        "read_by": _parse_id_list(msg.read_by),
        "created_at": msg.created_at.isoformat() if msg.created_at else datetime.now(timezone.utc).isoformat(),
    }


@router.get("/{workspace_id}/e2ee/keys")
async def get_workspace_e2ee_keys(
    workspace_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    cache_key = f"ws:e2ee_keys:{workspace_id}:{user.id}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    ws = (await db.execute(select(Workspace).where(Workspace.id == workspace_id))).scalar_one_or_none()
    members = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == workspace_id,
                WorkspaceMember.status == "active",
            )
        )
    ).scalars().all()

    member_user_ids = {m.user_id for m in members if m.user_id}
    if ws:
        member_user_ids.add(ws.owner_id)

    user_rows = (
        (await db.execute(select(User).where(User.id.in_(member_user_ids)))).scalars().all()
        if member_user_ids
        else []
    )
    member_public_keys = [
        {
            "user_id": u.id,
            "email": u.email,
            "name": u.full_name or u.email.split("@")[0],
            "public_key": u.e2ee_public_key,
        }
        for u in user_rows
        if u.e2ee_public_key
    ]

    my_envelopes: list[dict[str, Any]] = []
    latest_version = 0
    versions_by_user: dict[str, set[int]] = {}

    for m in members:
        envs = m.key_envelopes if isinstance(m.key_envelopes, list) else []
        if m.user_id:
            versions_by_user.setdefault(m.user_id, set())
            for env in envs:
                if not isinstance(env, dict):
                    continue
                kv = int(env.get("key_version") or 1)
                latest_version = max(latest_version, kv)
                versions_by_user[m.user_id].add(kv)
                if m.user_id == user.id:
                    my_envelopes.append(
                        {
                            "id": env.get("id") or f"{m.id}:{kv}",
                            "key_version": kv,
                            "sender_user_id": env.get("sender_user_id"),
                            "sender_public_key": env.get("sender_public_key"),
                            "wrapped_key": env.get("wrapped_key"),
                            "iv": env.get("iv"),
                        }
                    )

    my_envelopes.sort(key=lambda item: item["key_version"])
    members_without_envelope = [
        mk["user_id"]
        for mk in member_public_keys
        if latest_version > 0 and latest_version not in versions_by_user.get(mk["user_id"], set())
    ]

    payload = {
        "latest_key_version": latest_version,
        "envelopes": my_envelopes,
        "member_public_keys": member_public_keys,
        "members_without_envelope": members_without_envelope,
    }
    await cache.set_json(cache_key, payload, ttl_seconds=30)
    return payload


@router.post("/{workspace_id}/e2ee/keys", status_code=status.HTTP_201_CREATED)
async def upload_workspace_e2ee_keys(
    workspace_id: str,
    payload: WorkspaceKeysUpload,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)

    members = (
        await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.workspace_id == workspace_id,
                WorkspaceMember.status == "active",
            )
        )
    ).scalars().all()
    by_user_id = {m.user_id: m for m in members if m.user_id}

    ws = (await db.execute(select(Workspace).where(Workspace.id == workspace_id))).scalar_one_or_none()
    target_user_ids: list[str] = []

    for item in payload.envelopes:
        member = by_user_id.get(item.user_id)
        if not member and ws and ws.owner_id == item.user_id:
            owner_user = (await db.execute(select(User).where(User.id == item.user_id))).scalar_one_or_none()
            member = WorkspaceMember(
                id=str(uuid.uuid4()),
                workspace_id=workspace_id,
                user_id=item.user_id,
                email=(owner_user.email if owner_user else f"{item.user_id}@aegis.local").lower().strip(),
                role="owner",
                status="active",
                key_envelopes=[],
                joined_at=datetime.now(timezone.utc),
            )
            db.add(member)
            by_user_id[item.user_id] = member
        if not member:
            continue

        existing = [
            e
            for e in (member.key_envelopes if isinstance(member.key_envelopes, list) else [])
            if isinstance(e, dict) and int(e.get("key_version") or 1) != payload.key_version
        ]
        existing.append(
            {
                "id": str(uuid.uuid4()),
                "key_version": payload.key_version,
                "sender_user_id": user.id,
                "sender_public_key": item.sender_public_key,
                "wrapped_key": item.wrapped_key,
                "iv": item.iv,
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        member.key_envelopes = existing
        target_user_ids.append(item.user_id)

    await db.commit()
    await cache.delete_prefix(f"ws:e2ee_keys:{workspace_id}:")
    await chat_manager.broadcast(
        workspace_id,
        {
            "type": "e2ee_key_available",
            "key_version": payload.key_version,
            "target_user_ids": target_user_ids,
        },
    )
    return {"status": "ok", "key_version": payload.key_version, "count": len(target_user_ids)}


async def _resolve_sender_profile(db: AsyncSession, user: UserContext) -> tuple[str, str]:
    db_user = (await db.execute(select(User).where(User.id == user.id))).scalar_one_or_none()
    email = (db_user.email if db_user else None) or user.email or f"{user.id}@aegis.local"
    name = (db_user.full_name if db_user else None) or email.split("@")[0]
    return email, name


async def _create_and_broadcast_message(
    db: AsyncSession,
    workspace_id: str,
    user: UserContext,
    content: str = "",
    reply_to_id: str | None = None,
    client_temp_id: str | None = None,
    *,
    is_encrypted: bool = False,
    ciphertext: str | None = None,
    iv: str | None = None,
    key_version: int = 1,
    encryption_alg: str | None = None,
) -> dict[str, Any]:
    if is_encrypted:
        if not ciphertext or not iv:
            raise HTTPException(status_code=422, detail="Encrypted messages require ciphertext and iv.")
        text_clean = ""
    else:
        text_clean = content.strip()
        if not text_clean:
            raise HTTPException(status_code=422, detail="Message content cannot be empty.")

    email, sender_name = await _resolve_sender_profile(db, user)

    reply_preview: str | None = None
    reply_sender_name: str | None = None
    valid_reply_id: str | None = None
    if reply_to_id:
        parent_msg = (
            await db.execute(
                select(WorkspaceMessage).where(
                    WorkspaceMessage.id == reply_to_id,
                    WorkspaceMessage.workspace_id == workspace_id,
                )
            )
        ).scalar_one_or_none()
        if parent_msg:
            valid_reply_id = parent_msg.id
            if not is_encrypted and not parent_msg.is_encrypted:
                reply_preview = parent_msg.content[:240]
                reply_sender_name = parent_msg.sender_name or parent_msg.sender_email.split("@")[0]

    online_ids = await chat_manager.get_online_user_ids(workspace_id)
    delivered = list(dict.fromkeys([user.id, *online_ids]))
    read_by = [user.id]

    msg = WorkspaceMessage(
        id=str(uuid.uuid4()),
        workspace_id=workspace_id,
        sender_id=user.id,
        sender_email=email,
        sender_name=sender_name,
        content=text_clean,
        ciphertext=ciphertext if is_encrypted else None,
        iv=iv if is_encrypted else None,
        key_version=key_version if is_encrypted else 1,
        encryption_alg=(encryption_alg or "AES-256-GCM") if is_encrypted else None,
        is_encrypted=is_encrypted,
        reply_to_id=valid_reply_id,
        reply_preview=reply_preview,
        reply_sender_name=reply_sender_name,
        delivered_to=json.dumps(delivered),
        read_by=json.dumps(read_by),
    )
    db.add(msg)
    await db.commit()
    await db.refresh(msg)

    serialized = _serialize_message(msg)
    broadcast_payload: dict[str, Any] = {"type": "message", "message": serialized}
    if client_temp_id:
        broadcast_payload["client_temp_id"] = client_temp_id
    await chat_manager.broadcast(workspace_id, broadcast_payload)
    return serialized


async def _mark_messages_read(
    db: AsyncSession,
    workspace_id: str,
    user: UserContext,
    message_ids: list[str] | None = None,
) -> list[str]:
    stmt = select(WorkspaceMessage).where(
        WorkspaceMessage.workspace_id == workspace_id,
        WorkspaceMessage.sender_id != user.id,
    )
    if message_ids:
        stmt = stmt.where(WorkspaceMessage.id.in_(message_ids))
    result = await db.execute(stmt)
    updated_ids: list[str] = []
    for msg in result.scalars().all():
        delivered = _parse_id_list(msg.delivered_to)
        read_by = _parse_id_list(msg.read_by)
        changed = False
        if user.id not in delivered:
            delivered.append(user.id)
            msg.delivered_to = json.dumps(delivered)
            changed = True
        if user.id not in read_by:
            read_by.append(user.id)
            msg.read_by = json.dumps(read_by)
            changed = True
        if changed:
            updated_ids.append(msg.id)
    if updated_ids:
        await db.commit()
        await chat_manager.broadcast(
            workspace_id,
            {
                "type": "read_receipt",
                "user_id": user.id,
                "message_ids": updated_ids,
            },
        )
    return updated_ids


@router.get("/{workspace_id}/messages")
async def list_workspace_messages(
    workspace_id: str,
    limit: int = Query(default=200, ge=1, le=500),
    after: Optional[datetime] = Query(default=None),
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    stmt = select(WorkspaceMessage).where(WorkspaceMessage.workspace_id == workspace_id)
    if after is not None:
        stmt = stmt.where(WorkspaceMessage.created_at > after)
    result = await db.execute(stmt.order_by(desc(WorkspaceMessage.created_at)).limit(limit))
    messages = list(reversed(result.scalars().all()))

    delivered_changed = False
    for msg in messages:
        if msg.sender_id != user.id:
            delivered = _parse_id_list(msg.delivered_to)
            if user.id not in delivered:
                delivered.append(user.id)
                msg.delivered_to = json.dumps(delivered)
                delivered_changed = True
    if delivered_changed:
        await db.commit()

    return [_serialize_message(m) for m in messages]


@router.post("/{workspace_id}/messages", status_code=status.HTTP_201_CREATED)
async def create_workspace_message(
    workspace_id: str,
    payload: MessageCreate,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    return await _create_and_broadcast_message(
        db=db,
        workspace_id=workspace_id,
        user=user,
        content=payload.content,
        reply_to_id=payload.reply_to_id,
        is_encrypted=payload.is_encrypted,
        ciphertext=payload.ciphertext,
        iv=payload.iv,
        key_version=payload.key_version,
        encryption_alg=payload.encryption_alg,
    )


@router.post("/{workspace_id}/messages/read")
async def mark_workspace_messages_read_endpoint(
    workspace_id: str,
    payload: MessageReadRequest,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    updated_ids = await _mark_messages_read(db, workspace_id, user, payload.message_ids or None)
    return {"updated_ids": updated_ids}


@router.delete("/{workspace_id}/messages/{message_id}")
async def delete_workspace_message(
    workspace_id: str,
    message_id: str,
    user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    role = await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)
    msg = (
        await db.execute(
            select(WorkspaceMessage).where(
                WorkspaceMessage.id == message_id,
                WorkspaceMessage.workspace_id == workspace_id,
            )
        )
    ).scalar_one_or_none()
    if not msg:
        raise HTTPException(status_code=404, detail="Message not found.")
    if msg.sender_id != user.id and role not in {"owner", "admin"}:
        raise HTTPException(status_code=403, detail="You can only delete your own messages.")

    await db.delete(msg)
    await db.commit()
    await chat_manager.broadcast(
        workspace_id,
        {"type": "message_deleted", "message_id": message_id},
    )
    return {"status": "deleted", "message_id": message_id}


@router.websocket("/{workspace_id}/ws")
async def workspace_chat_websocket(
    websocket: WebSocket,
    workspace_id: str,
    token: str = Query(default=""),
):
    """Real-time WebSocket endpoint scoped to a single workspace."""
    if not token:
        await websocket.close(code=4001, reason="Authentication token is required.")
        return

    try:
        user = await _verify_access_token(token.strip())
    except TokenVerificationError:
        await websocket.close(code=4001, reason="Invalid or expired token.")
        return

    try:
        role = await require_workspace_permission(workspace_id, user, Permission.VIEW)
    except HTTPException:
        await websocket.close(code=4003, reason="Access denied for this workspace.")
        return

    async with app_db.AsyncSessionLocal() as session:
        email, sender_name = await _resolve_sender_profile(session, user)

    online_users = await chat_manager.connect(
        workspace_id=workspace_id,
        websocket=websocket,
        user_id=user.id,
        email=email,
        name=sender_name,
    )
    await websocket.send_json({
        "type": "connected",
        "workspace_id": workspace_id,
        "online_users": online_users,
    })

    try:
        while True:
            raw = await websocket.receive_json()
            if not isinstance(raw, dict):
                continue
            event_type = raw.get("type")

            if event_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if event_type == "typing":
                await chat_manager.broadcast(
                    workspace_id,
                    {
                        "type": "typing",
                        "user_id": user.id,
                        "email": email,
                        "name": sender_name,
                        "is_typing": bool(raw.get("is_typing")),
                    },
                    exclude_websocket=websocket,
                )
                continue

            if event_type == "e2ee_key_request":
                await chat_manager.broadcast(
                    workspace_id,
                    {
                        "type": "e2ee_key_request",
                        "user_id": user.id,
                        "public_key": raw.get("public_key"),
                    },
                    exclude_websocket=websocket,
                )
                continue

            if event_type == "message":
                is_encrypted = bool(raw.get("is_encrypted"))
                content = str(raw.get("content") or "")
                ciphertext = raw.get("ciphertext")
                iv = raw.get("iv")
                key_version = int(raw.get("key_version") or 1)
                encryption_alg = raw.get("encryption_alg")
                reply_to_id = raw.get("reply_to_id")
                client_temp_id = raw.get("client_temp_id")
                if is_encrypted:
                    if not ciphertext or not iv or len(str(ciphertext)) > 32768:
                        await websocket.send_json({
                            "type": "error",
                            "detail": "Invalid encrypted message payload.",
                            "client_temp_id": client_temp_id,
                        })
                        continue
                elif not content.strip() or len(content) > 4000:
                    await websocket.send_json({
                        "type": "error",
                        "detail": "Message must be between 1 and 4000 characters.",
                        "client_temp_id": client_temp_id,
                    })
                    continue
                async with app_db.AsyncSessionLocal() as session:
                    await _create_and_broadcast_message(
                        db=session,
                        workspace_id=workspace_id,
                        user=user,
                        content=content,
                        reply_to_id=str(reply_to_id) if reply_to_id else None,
                        client_temp_id=str(client_temp_id) if client_temp_id else None,
                        is_encrypted=is_encrypted,
                        ciphertext=str(ciphertext) if ciphertext else None,
                        iv=str(iv) if iv else None,
                        key_version=key_version,
                        encryption_alg=str(encryption_alg) if encryption_alg else None,
                    )
                continue

            if event_type == "read":
                msg_ids = raw.get("message_ids")
                clean_ids = [str(m) for m in msg_ids] if isinstance(msg_ids, list) else None
                async with app_db.AsyncSessionLocal() as session:
                    await _mark_messages_read(session, workspace_id, user, clean_ids)
                continue

            if event_type == "delete":
                msg_id = str(raw.get("message_id") or "")
                if not msg_id:
                    continue
                async with app_db.AsyncSessionLocal() as session:
                    msg = (
                        await session.execute(
                            select(WorkspaceMessage).where(
                                WorkspaceMessage.id == msg_id,
                                WorkspaceMessage.workspace_id == workspace_id,
                            )
                        )
                    ).scalar_one_or_none()
                    if msg and (msg.sender_id == user.id or role in {"owner", "admin"}):
                        await session.delete(msg)
                        await session.commit()
                        await chat_manager.broadcast(
                            workspace_id,
                            {"type": "message_deleted", "message_id": msg_id},
                        )
    except WebSocketDisconnect:
        pass
    finally:
        await chat_manager.disconnect(workspace_id, websocket)
