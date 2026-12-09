import asyncio
import json
import uuid
from datetime import datetime, timezone

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app import database as app_db
from app.api.auth import create_access_token
from app.database import get_db
from app.main import app
from app.models.scan import Scan
from app.models.user import User
from app.models.workspace import Workspace, WorkspaceApi, WorkspaceMember
from app.services import api_category_service
from app.services.ai_provider import AIProviderError, build_chat_request
from app.services.alternative_discovery_service import discover_alternatives
from app.services.cache_service import cache


@pytest.fixture
def ai_db(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'ai_dynamic.db'}")
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    monkeypatch.setattr(app_db, "engine", engine)
    monkeypatch.setattr(app_db, "AsyncSessionLocal", session_factory)

    async def override_get_db():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    asyncio.run(app_db.init_db())
    original_dynamic = list(api_category_service._DYNAMIC_CATEGORIES)

    yield session_factory

    api_category_service._DYNAMIC_CATEGORIES[:] = original_dynamic
    asyncio.run(cache.delete("categories:all", "categories:dynamic"))
    app.dependency_overrides.clear()
    asyncio.run(engine.dispose())


def test_build_chat_request_supports_azure_openai_foundry_github_and_openai():
    azure_url, azure_headers, azure_kind = build_chat_request(
        base_url="https://student-aegis.openai.azure.com",
        api_key="az-secret",
        model="gpt-4o-mini",
        azure_api_version="2024-10-21",
        azure_deployment="aegis-mini",
    )
    assert azure_kind == "azure_openai"
    assert azure_url == (
        "https://student-aegis.openai.azure.com/openai/deployments/aegis-mini/chat/completions"
        "?api-version=2024-10-21"
    )
    assert azure_headers["api-key"] == "az-secret"
    assert "Authorization" not in azure_headers

    foundry_url, foundry_headers, foundry_kind = build_chat_request(
        base_url="https://aegis-hub.services.ai.azure.com",
        api_key="foundry-secret",
        model="gpt-4o-mini",
    )
    assert foundry_kind == "azure_foundry"
    assert foundry_url == "https://aegis-hub.services.ai.azure.com/openai/v1/chat/completions"
    assert foundry_headers["Authorization"] == "Bearer foundry-secret"
    assert foundry_headers["api-key"] == "foundry-secret"

    gh_url, gh_headers, gh_kind = build_chat_request(
        base_url="https://models.github.ai/inference",
        api_key="gh-secret",
        model="openai/gpt-4o-mini",
    )
    assert gh_kind == "azure_foundry"
    assert gh_url == "https://models.github.ai/inference/chat/completions"
    assert gh_headers["Authorization"] == "Bearer gh-secret"

    oai_url, oai_headers, oai_kind = build_chat_request(
        base_url="https://api.openai.com/v1",
        api_key="sk-secret",
        model="gpt-4o-mini",
    )
    assert oai_kind == "openai"
    assert oai_url == "https://api.openai.com/v1/chat/completions"
    assert oai_headers["Authorization"] == "Bearer sk-secret"

    with pytest.raises(AIProviderError):
        build_chat_request(
            base_url="http://insecure.openai.azure.com",
            api_key="az-secret",
            model="gpt-4o-mini",
        )


@pytest.mark.asyncio
async def test_ai_dynamic_category_detection_registers_and_syncs_workspace_api(ai_db, monkeypatch):
    monkeypatch.setattr("app.services.ai_provider.ai_is_configured", lambda: True)

    async def fake_chat_json(**kwargs):
        return {
            "category": "E-Commerce & Retail API",
            "is_new_category": True,
            "confidence": 0.91,
            "reason": "Observed product catalog, cart, and order checkout resources.",
            "matched_signals": ["catalog", "cart", "checkout"],
        }

    monkeypatch.setattr("app.services.ai_provider.chat_completion_json", fake_chat_json)

    user_id = str(uuid.uuid4())
    ws_id = str(uuid.uuid4())
    api_id = str(uuid.uuid4())

    async with ai_db() as db:
        db.add(User(id=user_id, email="dev@aegis.test", full_name="Dev User"))
        db.add(Workspace(id=ws_id, name="Commerce Team", slug=f"ws-{ws_id[:8]}", owner_id=user_id))
        db.add(
            WorkspaceApi(
                id=api_id,
                workspace_id=ws_id,
                name="Storefront Core",
                base_url="https://api.storefront-demo.example/v2",
                category=None,
                environment="production",
                created_by=user_id,
            )
        )
        await db.commit()

        cat_res = await api_category_service.classify_api_with_ai(
            "https://api.storefront-demo.example/v2/catalog",
            result_json_dict={
                "response": {
                    "status_code": 200,
                    "content_type": "application/json",
                    "body": '{"products": [], "cart_token": "abc"}',
                }
            },
        )
        assert cat_res.category == "E-Commerce & Retail API"
        assert cat_res.detection_method == "ai_dynamic"
        assert cat_res.confidence == pytest.approx(0.91)

        updated = await api_category_service.sync_workspace_api_category(
            db,
            ws_id,
            "https://api.storefront-demo.example/v2/catalog",
            cat_res.category,
        )
        await db.commit()
        assert updated == 1

        refreshed_api = (
            await db.execute(select(WorkspaceApi).where(WorkspaceApi.id == api_id))
        ).scalar_one()
        assert refreshed_api.category == "E-Commerce & Retail API"

        cats = await api_category_service.get_all_categories(db)
        assert "E-Commerce & Retail API" in cats


@pytest.mark.asyncio
async def test_ai_recommendations_for_dynamic_category_ssrf_and_self_exclusion(ai_db, monkeypatch):
    monkeypatch.setattr("app.services.ai_provider.ai_is_configured", lambda: True)

    async def fake_chat_json(**kwargs):
        return {
            "alternatives": [
                {
                    "provider_name": "Storefront Demo",
                    "api_name": "Self Echo",
                    "description": "Target itself; should be excluded.",
                    "website_url": "https://storefront-demo.example",
                    "documentation_url": "https://api.storefront-demo.example/docs",
                    "api_endpoint_url": "https://api.storefront-demo.example/v2",
                    "main_functionality": "Catalog management",
                    "supported_features": ["Catalog", "Cart"],
                    "authentication_methods": ["Bearer Token"],
                    "pricing_model": "Commercial",
                    "compatibility_notes": "Self",
                    "relevance_reason": "Self",
                },
                {
                    "provider_name": "Shopify",
                    "api_name": "Shopify Storefront API",
                    "description": "GraphQL & REST storefront API for headless e-commerce checkouts and product catalogs.",
                    "website_url": "https://shopify.dev",
                    "documentation_url": "https://shopify.dev/docs/api/storefront",
                    "api_endpoint_url": "https://shopify.dev/api/storefront",
                    "main_functionality": "Product catalogs, carts, and checkout flows",
                    "supported_features": ["GraphQL Storefront", "Carts & Checkouts", "Multi-currency"],
                    "authentication_methods": ["X-Shopify-Storefront-Access-Token"],
                    "pricing_model": "Included with Shopify plans",
                    "pricing_url": "https://www.shopify.com/pricing",
                    "compatibility_notes": "Supports REST and GraphQL storefront queries.",
                    "relevance_reason": "Direct fit for headless storefront catalog and checkout workflows.",
                },
                {
                    "provider_name": "Medusa",
                    "api_name": "Medusa Store API",
                    "description": "Open-source commerce engine API.",
                    "website_url": "https://medusajs.com",
                    "documentation_url": "https://docs.medusajs.com",
                    "api_endpoint_url": "https://169.254.169.254/latest/meta-data",
                    "main_functionality": "Headless commerce API",
                    "supported_features": ["Carts", "Orders"],
                    "authentication_methods": ["Publishable API Key"],
                    "pricing_model": "Open source",
                    "compatibility_notes": "Self-hostable commerce REST API.",
                    "relevance_reason": "Alternative storefront API.",
                },
            ]
        }

    monkeypatch.setattr("app.services.ai_provider.chat_completion_json", fake_chat_json)

    async def fake_live_discover(*args, **kwargs):
        return {"alternatives": [], "is_cached": False, "retrieved_at": None, "warning": None}

    monkeypatch.setattr("app.services.live_api_discovery_service.discover_live", fake_live_discover)

    from app.security.url_validation import URLValidationError

    def fake_resolve(url: str):
        if "169.254.169.254" in url:
            raise URLValidationError("Blocked metadata IP")
        return url, "104.18.1.1"

    monkeypatch.setattr("app.services.alternative_discovery_service.resolve_and_validate", fake_resolve)

    res = await discover_alternatives(
        target_url="https://api.storefront-demo.example/v2/catalog",
        target_hostname="api.storefront-demo.example",
        category="E-Commerce & Retail API",
        limit=5,
        include_live=True,
        refresh_live=True,
    )

    assert res["category"] == "E-Commerce & Retail API"
    names = [item["provider_name"] for item in res["alternatives"]]
    assert "Storefront Demo" not in names
    assert "Shopify" in names
    assert "Medusa" in names

    shopify = next(item for item in res["alternatives"] if item["provider_name"] == "Shopify")
    assert shopify["discovery_source"] == "ai_recommended"
    assert shopify["metadata_verification_status"] == "ai_recommended"
    assert shopify["verification_status"] == "unverified"
    assert shopify["endpoint_status"] == "verified"
    assert shopify["api_endpoint_url"] == "https://shopify.dev/api/storefront"

    medusa = next(item for item in res["alternatives"] if item["provider_name"] == "Medusa")
    assert medusa["endpoint_status"] == "endpoint_unverified"
    assert medusa["api_endpoint_url"] is None


@pytest.mark.asyncio
async def test_detect_category_and_ai_diagnostic_routes_end_to_end(ai_db, monkeypatch):
    user_id = str(uuid.uuid4())
    ws_id = str(uuid.uuid4())
    scan_id = str(uuid.uuid4())
    api_id = str(uuid.uuid4())
    token = create_access_token(user_id, "owner@aegis.test")

    async with ai_db() as db:
        db.add(User(id=user_id, email="owner@aegis.test", full_name="Owner"))
        db.add(Workspace(id=ws_id, name="Media Team", slug=f"media-{ws_id[:6]}", owner_id=user_id))
        db.add(WorkspaceMember(id=str(uuid.uuid4()), workspace_id=ws_id, user_id=user_id, email="owner@aegis.test", role="owner"))
        db.add(
            WorkspaceApi(
                id=api_id,
                workspace_id=ws_id,
                name="Audio Tracks API",
                base_url="https://api.audio-catalog.example",
                category=None,
                environment="staging",
                created_by=user_id,
            )
        )
        db.add(
            Scan(
                id=scan_id,
                user_id=user_id,
                workspace_id=ws_id,
                url="https://api.audio-catalog.example/v1/tracks",
                hostname="api.audio-catalog.example",
                status="completed",
                assessment_score=82.0,
                completed_at=datetime.now(timezone.utc),
                result_json=json.dumps(
                    {
                        "scan_id": scan_id,
                        "url": "https://api.audio-catalog.example/v1/tracks",
                        "api_category": {
                            "category": "Unknown / Unclassified",
                            "confidence": 0.0,
                            "reason": "No heuristic signals",
                            "detection_method": "none",
                            "requires_user_confirmation": True,
                            "matched_signals": [],
                            "user_category": None,
                        },
                    }
                ),
            )
        )
        await db.commit()

    monkeypatch.setattr(
        "app.api.routes.get_ai_status_summary",
        lambda: {
            "configured": True,
            "provider_type": "azure_openai",
            "endpoint_host": "student-ai.openai.azure.com",
            "model": "gpt-4o-mini",
            "azure_api_version": "2024-10-21",
        },
    )
    monkeypatch.setattr("app.api.routes.ai_is_configured", lambda: True)
    monkeypatch.setattr("app.services.ai_provider.ai_is_configured", lambda: True)

    async def fake_chat_text(**kwargs):
        return "AEGIS Azure AI online"

    async def fake_chat_json(**kwargs):
        sys_p = kwargs.get("system_prompt", "")
        if "domain classifier" in sys_p:
            return {
                "category": "Music Streaming API",
                "is_new_category": True,
                "confidence": 0.93,
                "reason": "Tracks endpoint serves streaming audio catalog.",
                "matched_signals": ["tracks", "audio-catalog"],
            }
        return {
            "alternatives": [
                {
                    "provider_name": "Spotify",
                    "api_name": "Spotify Web API",
                    "description": "Music streaming metadata, tracks, albums, and playlist endpoints.",
                    "website_url": "https://developer.spotify.com",
                    "documentation_url": "https://developer.spotify.com/documentation/web-api",
                    "api_endpoint_url": "https://api.spotify.com/v1",
                    "main_functionality": "Audio catalog & playlists",
                    "supported_features": ["Tracks", "Playlists", "Search"],
                    "authentication_methods": ["OAuth 2.0"],
                    "pricing_model": "Free developer tier",
                    "compatibility_notes": "REST JSON API.",
                    "relevance_reason": "Leading audio tracks API alternative.",
                }
            ]
        }

    monkeypatch.setattr("app.api.routes.chat_completion_text", fake_chat_text)
    monkeypatch.setattr("app.services.ai_provider.chat_completion_json", fake_chat_json)
    monkeypatch.setattr(
        "app.services.live_api_discovery_service.discover_live",
        lambda *a, **kw: asyncio.sleep(0, result={"alternatives": [], "is_cached": False}),
    )
    monkeypatch.setattr(
        "app.services.alternative_discovery_service.resolve_and_validate",
        lambda u: (u, "35.186.224.25"),
    )

    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {token}"}
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        status_resp = await client.get("/api/ai/status")
        assert status_resp.status_code == 200
        assert status_resp.json()["provider_type"] == "azure_openai"
        assert "az-secret" not in status_resp.text

        test_resp = await client.post("/api/ai/test", headers=headers)
        assert test_resp.status_code == 200
        assert test_resp.json()["ok"] is True
        assert "AEGIS Azure AI online" in test_resp.json()["reply"]

        detect_resp = await client.post(f"/api/scans/{scan_id}/category/detect", headers=headers)
        assert detect_resp.status_code == 200
        det_json = detect_resp.json()
        assert det_json["category"] == "Music Streaming API"
        assert det_json["detection_method"] == "ai_dynamic"

        cats_resp = await client.get("/api/categories")
        assert cats_resp.status_code == 200
        assert "Music Streaming API" in cats_resp.json()["categories"]

        ws_apis_resp = await client.get(f"/api/workspaces/{ws_id}/apis", headers=headers)
        assert ws_apis_resp.status_code == 200
        assert ws_apis_resp.json()[0]["category"] == "Music Streaming API"

        alt_resp = await client.get(f"/api/scans/{scan_id}/alternatives", headers=headers)
        assert alt_resp.status_code == 200
        alt_json = alt_resp.json()
        assert alt_json["category"] == "Music Streaming API"
        assert alt_json["alternatives"][0]["provider_name"] == "Spotify"
        assert alt_json["alternatives"][0]["discovery_source"] == "ai_recommended"

        custom_resp = await client.post(
            "/api/categories",
            json={"category": "Logistics & Shipping API"},
            headers=headers,
        )
        assert custom_resp.status_code == 200
        assert "Logistics & Shipping API" in custom_resp.json()["categories"]
