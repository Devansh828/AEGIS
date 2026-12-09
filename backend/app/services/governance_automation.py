"""Evidence-based policy evaluation and automatic incident recording using unified models."""
from __future__ import annotations

import json
import logging
import uuid
from typing import Any
from urllib.parse import urlparse

from sqlalchemy import select

from app import database as app_db
from app.models.workspace import Workspace, WorkspaceIncident
from app.services.cache_service import cache

logger = logging.getLogger(__name__)

DEFAULT_BASELINE_POLICIES: list[dict[str, Any]] = [
    {"id": "baseline-https", "name": "HTTPS transport required", "rule_type": "https_required", "configuration": {}, "enabled": True},
    {"id": "baseline-hsts", "name": "HSTS required", "rule_type": "hsts_required", "configuration": {}, "enabled": True},
    {"id": "baseline-score", "name": "Minimum security score 75", "rule_type": "minimum_score", "configuration": {"threshold": 75}, "enabled": True},
    {"id": "baseline-coverage", "name": "Minimum assessment coverage 75%", "rule_type": "minimum_coverage", "configuration": {"threshold": 75}, "enabled": True},
]


def _extract_findings_by_name(scan: dict[str, Any]) -> dict[str, dict[str, Any]]:
    raw_json = scan.get("result_json")
    data: dict[str, Any] = {}
    if isinstance(raw_json, str) and raw_json:
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                data = parsed
        except Exception:
            data = {}
    elif isinstance(raw_json, dict):
        data = raw_json

    findings_map: dict[str, dict[str, Any]] = {}
    test_results = data.get("test_results") if isinstance(data.get("test_results"), dict) else {}
    for res in test_results.values():
        if not isinstance(res, dict):
            continue
        for finding in res.get("findings") or []:
            if not isinstance(finding, dict):
                continue
            key = str(finding.get("check") or finding.get("name") or finding.get("title") or "").strip().lower()
            if key:
                findings_map[key] = finding

    for finding in scan.get("findings") or []:
        if isinstance(finding, dict):
            key = str(finding.get("check") or finding.get("title") or finding.get("name") or "").strip().lower()
            if key and key not in findings_map:
                findings_map[key] = finding
    return findings_map


def evaluate_policy(policy: dict[str, Any] | Any, scan: dict[str, Any]) -> dict[str, Any]:
    """Evaluate a security policy rule against observed scan evidence."""
    kind = policy.get("rule_type") if isinstance(policy, dict) else getattr(policy, "rule_type", "")
    config = (policy.get("configuration") if isinstance(policy, dict) else getattr(policy, "configuration", None)) or {}
    target_url = str(scan.get("target_url") or scan.get("url") or "")
    findings_by_name = _extract_findings_by_name(scan)

    outcome = "compliant"
    why = "Observed evidence satisfies this policy requirement."

    if kind == "https_required":
        scheme = urlparse(target_url).scheme.lower()
        if scheme != "https":
            outcome = "non_compliant"
            why = f"Target endpoint uses '{scheme or 'unknown'}' instead of HTTPS."

    elif kind == "hsts_required":
        hsts = findings_by_name.get("strict-transport-security") or findings_by_name.get("hsts")
        if not hsts:
            outcome = "inconclusive"
            why = "HSTS control evidence was not collected in this scan."
        elif hsts.get("status") != "pass":
            outcome = "non_compliant"
            why = "Strict-Transport-Security header is missing or misconfigured."

    elif kind == "csp_required":
        csp = findings_by_name.get("content-security-policy") or findings_by_name.get("csp")
        if not csp:
            outcome = "inconclusive"
            why = "Content-Security-Policy evidence was not collected in this scan."
        elif csp.get("status") != "pass":
            outcome = "non_compliant"
            why = "Content-Security-Policy header is missing or non-compliant."

    elif kind == "content_type_options_required":
        cto = findings_by_name.get("x-content-type-options")
        if not cto:
            outcome = "inconclusive"
            why = "X-Content-Type-Options evidence was not collected in this scan."
        elif cto.get("status") != "pass":
            outcome = "non_compliant"
            why = "X-Content-Type-Options: nosniff header is missing."

    elif kind == "minimum_score":
        threshold = float(config.get("threshold", 75.0))
        score = scan.get("score") if scan.get("score") is not None else scan.get("assessment_score")
        if score is None:
            outcome = "inconclusive"
            why = "Scan assessment score is unavailable."
        elif float(score) < threshold:
            outcome = "non_compliant"
            why = f"Assessment score {score} is below required threshold {threshold}."

    elif kind == "minimum_coverage":
        min_cov = float(config.get("threshold", 75.0))
        cov = scan.get("assessment_coverage")
        if cov is None:
            outcome = "inconclusive"
            why = "Assessment coverage is unavailable."
        elif float(cov) < min_cov:
            outcome = "non_compliant"
            why = f"Assessment coverage {cov}% is below required {min_cov}%."

    elif kind == "maximum_critical_findings":
        limit = int(config.get("limit", 0))
        criticals = sum(1 for f in scan.get("findings", []) if str(f.get("severity", "")).lower() == "critical")
        if criticals > limit:
            outcome = "non_compliant"
            why = f"Detected {criticals} critical findings (policy allows maximum {limit})."

    elif kind == "scan_frequency_days":
        days = scan.get("days_since_previous_scan")
        if days is None:
            outcome = "inconclusive"
            why = "Insufficient scan history to evaluate scan cadence."
        elif days > float(config.get("days", 30)):
            outcome = "non_compliant"
            why = f"{days:.1f} days elapsed since previous scan."

    else:
        outcome = "inconclusive"
        why = f"Policy rule '{kind}' requires additional evidence."

    return {
        "outcome": outcome,
        "reason": why[:2000],
        "evidence": {"policy_type": kind, "scan_id": scan.get("id")},
    }


def resolve_workspace_policies(workspace: Workspace | None) -> list[dict[str, Any]]:
    """Return enabled workspace policy rules, falling back to baseline rules if unset."""
    raw = (workspace.policies if workspace and isinstance(workspace.policies, list) else []) or []
    active = [p for p in raw if isinstance(p, dict) and p.get("enabled", True)]
    return active if active else DEFAULT_BASELINE_POLICIES


async def process_workspace_scan(scan: dict[str, Any], findings: list[dict[str, Any]]) -> None:
    """Create persistent incidents for high/critical workspace findings."""
    workspace_id = scan.get("workspace_id")
    user_id = scan.get("user_id")
    if not workspace_id:
        return

    try:
        async with app_db.AsyncSessionLocal() as session:
            created_any = False
            for finding in findings:
                severity = str(finding.get("severity", "")).lower()
                if severity not in {"high", "critical"}:
                    continue
                title = str(finding.get("title") or "High/Critical Vulnerability")[:240]
                existing = await session.execute(
                    select(WorkspaceIncident).where(
                        WorkspaceIncident.workspace_id == workspace_id,
                        WorkspaceIncident.related_scan_id == scan["id"],
                        WorkspaceIncident.title == title,
                    )
                )
                if existing.scalar_one_or_none():
                    continue
                session.add(
                    WorkspaceIncident(
                        id=str(uuid.uuid4()),
                        workspace_id=workspace_id,
                        related_scan_id=scan["id"],
                        title=title,
                        description=finding.get("description") or finding.get("evidence"),
                        severity=severity,
                        status="open",
                        created_by=user_id,
                    )
                )
                created_any = True
            await session.commit()
            if created_any:
                await cache.delete(f"ws:incidents:{workspace_id}")
                await cache.delete_prefix(f"ws:analytics:{workspace_id}:")
    except Exception as exc:
        logger.warning("Workspace scan governance processing failed: %s", exc)
