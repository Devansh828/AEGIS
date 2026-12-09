"""
app/api/analytics_routes.py — Workspace security posture analytics aggregated across unified tables.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import UserContext, get_current_user_optional
from app.config import get_settings
from app.database import get_db
from app.models.finding import Finding
from app.models.scan import Scan
from app.models.workspace import Workspace, WorkspaceApi, WorkspaceIncident, WorkspaceTask
from app.security.workspace_authorization import Permission, require_workspace_permission
from app.services.cache_service import cache
from app.services.governance_automation import evaluate_policy, resolve_workspace_policies

router = APIRouter(prefix="/workspaces", tags=["Workspace Analytics"])


@router.get("/{workspace_id}/analytics")
async def workspace_analytics(
    workspace_id: str,
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    project_id: str | None = None,
    severity: str | None = None,
    member_id: str | None = None,
    scan_status: str | None = None,
    user: UserContext | None = Depends(get_current_user_optional),
    db: AsyncSession = Depends(get_db),
):
    if not user:
        raise HTTPException(401, "Sign in to view workspace analytics.")
    await require_workspace_permission(workspace_id, user, Permission.VIEW, db=db)

    filter_sig = hashlib.sha256(
        json.dumps(
            {
                "from": date_from.isoformat() if date_from else None,
                "to": date_to.isoformat() if date_to else None,
                "project_id": project_id,
                "severity": severity,
                "member_id": member_id,
                "scan_status": scan_status,
            },
            sort_keys=True,
        ).encode("utf-8")
    ).hexdigest()[:16]
    cache_key = f"ws:analytics:{workspace_id}:{filter_sig}"
    cached = await cache.get_json(cache_key)
    if cached is not None:
        return cached

    truncated_dimensions: list[str] = []

    # 1. APIs
    api_stmt = select(WorkspaceApi).where(WorkspaceApi.workspace_id == workspace_id)
    if project_id:
        api_stmt = api_stmt.where(WorkspaceApi.project_id == project_id)
    api_rows = (await db.execute(api_stmt.limit(1000))).scalars().all()
    apis = [
        {
            "id": a.id,
            "project_id": a.project_id,
            "project_name": a.project_name,
            "category": a.category,
            "environment": a.custom_environment if a.environment == "custom" and a.custom_environment else a.environment,
            "status": a.status,
        }
        for a in api_rows
    ]

    # 2. Scans (ad-hoc, OpenAPI, & scheduled)
    scan_query = select(Scan).where(Scan.workspace_id == workspace_id)
    if date_from:
        scan_query = scan_query.where(Scan.started_at >= date_from)
    if date_to:
        scan_query = scan_query.where(Scan.started_at < date_to)
    if member_id:
        scan_query = scan_query.where(Scan.user_id == member_id)
    if scan_status:
        scan_query = scan_query.where(Scan.status == scan_status)
    scans = (await db.execute(scan_query.order_by(Scan.started_at.asc()).limit(1000))).scalars().all()

    # 3. Findings
    findings_query = (
        select(Finding.severity)
        .join(Scan, Finding.scan_id == Scan.id)
        .where(Scan.workspace_id == workspace_id)
    )
    if severity:
        findings_query = findings_query.where(Finding.severity.ilike(severity))
    if date_from:
        findings_query = findings_query.where(Finding.created_at >= date_from)
    if date_to:
        findings_query = findings_query.where(Finding.created_at < date_to)
    findings = [{"severity": item[0]} for item in (await db.execute(findings_query.limit(2000))).all()]

    # 4. Incidents
    incident_query = select(WorkspaceIncident).where(WorkspaceIncident.workspace_id == workspace_id)
    if date_from:
        incident_query = incident_query.where(WorkspaceIncident.created_at >= date_from)
    if date_to:
        incident_query = incident_query.where(WorkspaceIncident.created_at < date_to)
    incidents = (await db.execute(incident_query.limit(1000))).scalars().all()

    # 5. Tasks
    task_rows = (
        await db.execute(
            select(WorkspaceTask).where(WorkspaceTask.workspace_id == workspace_id).limit(1000)
        )
    ).scalars().all()

    # 6. Policy baseline evaluation against completed scans
    ws = (await db.execute(select(Workspace).where(Workspace.id == workspace_id))).scalar_one_or_none()
    active_policies = resolve_workspace_policies(ws)
    completed_scans = [s for s in scans if s.status == "completed"]
    outcomes: Counter[str] = Counter()
    for scan_obj in completed_scans[:100]:
        scan_ctx = {
            "id": scan_obj.id,
            "target_url": scan_obj.url,
            "score": scan_obj.assessment_score,
            "assessment_coverage": scan_obj.assessment_coverage,
            "result_json": scan_obj.result_json,
        }
        for policy in active_policies:
            res = evaluate_policy(policy, scan_ctx)
            outcomes[res["outcome"]] += 1

    eval_total = sum(outcomes.values())
    conclusive_total = outcomes["compliant"] + outcomes["non_compliant"]
    policy_compliance_rate = round(outcomes["compliant"] / conclusive_total, 4) if conclusive_total else None

    active_apis = [a for a in apis if a.get("status") != "archived"]
    severity_counts = Counter(f["severity"].lower() for f in findings if f.get("severity"))
    coverage_values = [s.assessment_coverage for s in scans if s.assessment_coverage is not None]
    scores = [s.assessment_score for s in scans if s.assessment_score is not None]

    timeline_map: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"scans": 0, "scores": [], "coverages": []}
    )
    for s in scans:
        if s.started_at:
            bucket = s.started_at.strftime("%Y-%m-%d")
            timeline_map[bucket]["scans"] += 1
            if s.assessment_score is not None:
                timeline_map[bucket]["scores"].append(s.assessment_score)
            if s.assessment_coverage is not None:
                timeline_map[bucket]["coverages"].append(s.assessment_coverage)
    trend = [
        {
            "date": day,
            "scans": bucket_data["scans"],
            "average_score": round(sum(bucket_data["scores"]) / len(bucket_data["scores"]), 1)
            if bucket_data["scores"]
            else None,
            "average_coverage": round(sum(bucket_data["coverages"]) / len(bucket_data["coverages"]), 1)
            if bucket_data["coverages"]
            else None,
        }
        for day, bucket_data in sorted(timeline_map.items())
    ]

    # Incident metrics
    open_statuses = {"open", "acknowledged", "investigating", "remediation_in_progress"}
    mttr_hours_samples: list[float] = []
    for inc in incidents:
        if inc.resolved_at and inc.created_at:
            delta = (inc.resolved_at - inc.created_at).total_seconds() / 3600.0
            if delta >= 0:
                mttr_hours_samples.append(delta)
    mttr_hours = round(sum(mttr_hours_samples) / len(mttr_hours_samples), 1) if mttr_hours_samples else None

    # Scheduled execution metrics derived directly from consolidated Scan rows
    scheduled_runs = [s for s in scans if s.schedule_id is not None]
    finished_scheduled = [s for s in scheduled_runs if s.status in {"completed", "failed"}]
    scheduled_success_rate = (
        round(sum(1 for s in finished_scheduled if s.status == "completed") / len(finished_scheduled), 4)
        if finished_scheduled
        else None
    )

    if len(api_rows) >= 1000:
        truncated_dimensions.append("apis")
    if len(scans) >= 1000:
        truncated_dimensions.append("scans")
    if len(findings) >= 2000:
        truncated_dimensions.append("findings")
    if len(incidents) >= 1000:
        truncated_dimensions.append("incidents")

    data_limitations: list[str] = []
    if truncated_dimensions:
        data_limitations.append(
            f"Query results capped at row limit for: {', '.join(truncated_dimensions)}."
        )

    payload = {
        "apis": {
            "total": len(active_apis),
            "by_category": dict(Counter((a.get("category") or "uncategorized") for a in active_apis)),
            "by_environment": dict(Counter((a.get("environment") or "development") for a in active_apis)),
        },
        "scans": {
            "total": len(scans),
            "completed": sum(1 for s in scans if s.status == "completed"),
            "failed": sum(1 for s in scans if s.status == "failed"),
            "average_score": round(sum(scores) / len(scores), 1) if scores else None,
            "average_coverage": round(sum(coverage_values) / len(coverage_values), 1) if coverage_values else None,
            "trend": trend,
        },
        "findings": {
            "total": len(findings),
            "by_severity": dict(severity_counts),
        },
        "incidents": {
            "open": sum(1 for inc in incidents if inc.status in open_statuses),
            "total": len(incidents),
            "mean_time_to_remediate_hours": mttr_hours,
        },
        "policy": {
            "evaluations": eval_total,
            "compliant": outcomes["compliant"],
            "non_compliant": outcomes["non_compliant"],
            "inconclusive": outcomes["inconclusive"],
            "compliance_rate": policy_compliance_rate,
        },
        "automation": {
            "scheduled_runs": len(scheduled_runs),
            "success_rate": scheduled_success_rate,
        },
        "tasks": {
            "total": len(task_rows),
            "open": sum(1 for t in task_rows if t.status in {"todo", "in_progress"}),
            "completed": sum(1 for t in task_rows if t.status == "completed"),
        },
        "data_limitations": data_limitations,
    }
    await cache.set_json(cache_key, payload, ttl_seconds=get_settings().analytics_cache_ttl_seconds)
    return payload
