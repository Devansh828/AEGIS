"""
app/services/history_service.py — Scan history and comparison.
"""
from __future__ import annotations

import json
from typing import List, Optional, Tuple

from sqlalchemy import case, desc, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.finding import Finding
from app.models.scan import Scan
from app.schemas import (
    ComparisonFindingChange,
    ComparisonOut,
    HistoryOut,
    ScanSummary,
)
from app.services.cache_service import cache


async def list_scans(
    db: AsyncSession,
    limit: int = 50,
    offset: int = 0,
    scope: str = "workspace",
    user_id: Optional[str] = None,
    workspace_id: Optional[str] = None,
) -> HistoryOut:
    # 1. Guest mode (unauthenticated): strictly do NOT retrieve data from database
    if not user_id:
        return HistoryOut(scans=[], total=0, my_total=0, workspace_total=0)

    cache_key = f"history:{user_id}:{scope}:{workspace_id or 'none'}:{limit}:{offset}"
    cached = await cache.get_json(cache_key)
    if cached:
        return HistoryOut(**cached)

    # 2. Fetch both personal & workspace totals in a single conditional-aggregate query
    my_cond = (Scan.user_id == user_id) & Scan.workspace_id.is_(None)
    counts_filter = or_(my_cond, Scan.workspace_id == workspace_id) if workspace_id else my_cond
    counts_stmt = select(
        func.count(case((my_cond, Scan.id))),
        func.count(case((Scan.workspace_id == workspace_id, Scan.id))) if workspace_id else literal(0),
    ).where(counts_filter)
    counts_row = (await db.execute(counts_stmt)).one()
    my_total = int(counts_row[0] or 0)
    workspace_total = int(counts_row[1] or 0)

    # Workspace history must be strictly scoped to the selected workspace_id.
    query = select(Scan).order_by(desc(Scan.started_at))
    if scope == "my":
        query = query.where(my_cond)
    elif workspace_id:
        query = query.where(Scan.workspace_id == workspace_id)
    else:
        empty_out = HistoryOut(
            scans=[],
            total=0,
            my_total=my_total,
            workspace_total=0,
        )
        await cache.set_json(cache_key, empty_out.model_dump(mode="json"), ttl_seconds=30)
        return empty_out
    total = my_total if scope == "my" else workspace_total

    query = query.limit(limit).offset(offset)
    result = await db.execute(query)
    scans = result.scalars().all()

    out = HistoryOut(
        scans=[ScanSummary.model_validate(s) for s in scans],
        total=total,
        my_total=my_total,
        workspace_total=workspace_total,
    )
    await cache.set_json(cache_key, out.model_dump(mode="json"), ttl_seconds=30)
    return out


async def compare_scans(
    scan_id_a: str, scan_id_b: str, db: AsyncSession
) -> Optional[ComparisonOut]:
    result_a = await db.execute(select(Scan).where(Scan.id == scan_id_a))
    result_b = await db.execute(select(Scan).where(Scan.id == scan_id_b))
    scan_a = result_a.scalar_one_or_none()
    scan_b = result_b.scalar_one_or_none()

    if not scan_a or not scan_b:
        return None

    # Get findings from each scan
    findings_a = await db.execute(select(Finding).where(Finding.scan_id == scan_id_a))
    findings_b = await db.execute(select(Finding).where(Finding.scan_id == scan_id_b))
    list_a = findings_a.scalars().all()
    list_b = findings_b.scalars().all()

    # Build lookup by (title, category)
    map_a = {(f.title, f.category): f for f in list_a}
    map_b = {(f.title, f.category): f for f in list_b}

    keys_a = set(map_a.keys())
    keys_b = set(map_b.keys())

    changes: List[ComparisonFindingChange] = []

    # New in B
    for key in keys_b - keys_a:
        f = map_b[key]
        changes.append(ComparisonFindingChange(
            title=f.title,
            category=f.category,
            status="new",
            severity_after=f.severity,
        ))

    # Not detected in B (was in A)
    for key in keys_a - keys_b:
        f = map_a[key]
        changes.append(ComparisonFindingChange(
            title=f.title,
            category=f.category,
            status="not_detected",
            severity_before=f.severity,
        ))

    # Present in both — check severity change
    for key in keys_a & keys_b:
        fa = map_a[key]
        fb = map_b[key]
        if fa.severity != fb.severity:
            changes.append(ComparisonFindingChange(
                title=fa.title,
                category=fa.category,
                status="severity_changed",
                severity_before=fa.severity,
                severity_after=fb.severity,
            ))
        else:
            changes.append(ComparisonFindingChange(
                title=fa.title,
                category=fa.category,
                status="unchanged",
                severity_before=fa.severity,
                severity_after=fb.severity,
            ))

    # Latency comparison
    latency_a = _get_avg_latency(scan_a)
    latency_b = _get_avg_latency(scan_b)
    latency_change = None
    if latency_a is not None and latency_b is not None:
        latency_change = round(latency_b - latency_a, 2)

    score_change = None
    if scan_a.assessment_score is not None and scan_b.assessment_score is not None:
        score_change = round(scan_b.assessment_score - scan_a.assessment_score, 1)

    coverage_change = None
    if scan_a.assessment_coverage is not None and scan_b.assessment_coverage is not None:
        coverage_change = round(scan_b.assessment_coverage - scan_a.assessment_coverage, 1)

    return ComparisonOut(
        scan_a=ScanSummary.model_validate(scan_a),
        scan_b=ScanSummary.model_validate(scan_b),
        score_change=score_change,
        coverage_change=coverage_change,
        latency_change_ms=latency_change,
        finding_changes=changes,
    )


def _get_avg_latency(scan: Scan) -> Optional[float]:
    if not scan.result_json:
        return None
    try:
        data = json.loads(scan.result_json)
        return data.get("visualizations", {}).get("latency", {}).get("avg_ms")
    except Exception:
        return None
