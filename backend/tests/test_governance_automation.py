import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app import database as app_db
from app.models.workspace import Workspace, WorkspaceIncident
from app.services.governance_automation import (
    DEFAULT_BASELINE_POLICIES,
    evaluate_policy,
    process_workspace_scan,
    resolve_workspace_policies,
)


def test_evaluate_policy_outcomes():
    https_policy = {"rule_type": "https_required", "configuration": {}}
    assert evaluate_policy(https_policy, {"url": "https://api.example.com"})["outcome"] == "compliant"
    assert evaluate_policy(https_policy, {"url": "http://api.example.com"})["outcome"] == "non_compliant"

    hsts_policy = {"rule_type": "hsts_required", "configuration": {}}
    assert evaluate_policy(hsts_policy, {"url": "https://api.example.com"})["outcome"] == "inconclusive"
    assert (
        evaluate_policy(
            hsts_policy,
            {
                "url": "https://api.example.com",
                "findings": [{"check": "Strict-Transport-Security", "status": "fail"}],
            },
        )["outcome"]
        == "non_compliant"
    )
    assert (
        evaluate_policy(
            hsts_policy,
            {
                "url": "https://api.example.com",
                "findings": [{"check": "Strict-Transport-Security", "status": "pass"}],
            },
        )["outcome"]
        == "compliant"
    )

    score_policy = {"rule_type": "minimum_score", "configuration": {"threshold": 80}}
    assert evaluate_policy(score_policy, {"assessment_score": 85})["outcome"] == "compliant"
    assert evaluate_policy(score_policy, {"assessment_score": 60})["outcome"] == "non_compliant"

    cov_policy = {"rule_type": "minimum_coverage", "configuration": {"threshold": 75}}
    assert evaluate_policy(cov_policy, {"assessment_coverage": 90})["outcome"] == "compliant"
    assert evaluate_policy(cov_policy, {"assessment_coverage": 40})["outcome"] == "non_compliant"


def test_resolve_workspace_policies_falls_back_to_baseline():
    assert resolve_workspace_policies(None) == DEFAULT_BASELINE_POLICIES
    custom = Workspace(
        id=str(uuid.uuid4()),
        name="SecOps",
        slug="secops",
        owner_id=str(uuid.uuid4()),
        policies=[{"id": "p1", "name": "Min 90", "rule_type": "minimum_score", "configuration": {"threshold": 90}, "enabled": True}],
    )
    resolved = resolve_workspace_policies(custom)
    assert len(resolved) == 1
    assert resolved[0]["rule_type"] == "minimum_score"


@pytest.mark.asyncio
async def test_process_workspace_scan_creates_and_deduplicates_incidents(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'gov.db'}")
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(app_db, "engine", engine)
    monkeypatch.setattr(app_db, "AsyncSessionLocal", session_factory)

    await app_db.init_db()

    ws_id = str(uuid.uuid4())
    user_id = str(uuid.uuid4())
    scan_id = str(uuid.uuid4())

    async with session_factory() as db:
        db.add(Workspace(id=ws_id, name="Gov", slug=f"gov-{ws_id[:6]}", owner_id=user_id, policies=[]))
        await db.commit()

    scan_payload = {
        "id": scan_id,
        "workspace_id": ws_id,
        "user_id": user_id,
        "started_at": datetime.now(timezone.utc),
    }
    findings = [
        {"title": "Missing AuthZ", "severity": "critical", "description": "Endpoint allows anonymous access"},
        {"title": "Permissive CORS", "severity": "high", "description": "Wildcard ACAO"},
        {"title": "Minor Info Header", "severity": "low", "description": "Non-critical"},
    ]

    await process_workspace_scan(scan_payload, findings)
    await process_workspace_scan(scan_payload, findings)  # duplicate run should not create extra incidents

    async with session_factory() as db:
        incidents = (
            await db.execute(select(WorkspaceIncident).where(WorkspaceIncident.workspace_id == ws_id))
        ).scalars().all()
        assert len(incidents) == 2
        assert {i.severity for i in incidents} == {"critical", "high"}

    await engine.dispose()
