"""
app/config.py — Application settings loaded from environment variables.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_BACKEND_DIR = Path(__file__).resolve().parent.parent
_ENV_FILE = _BACKEND_DIR / ".env"
_ROOT_ENV_FILE = _BACKEND_DIR.parent / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(_ENV_FILE, _ROOT_ENV_FILE, ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Application
    app_env: str = "development"
    secret_key: str = "change-me"
    allowed_origins: str = "http://localhost:3000,http://localhost:5173,http://localhost:4173"

    # Database
    database_url: str = "sqlite+aiosqlite:///./api_sentinel.db"

    # Caching & Redis (optional; falls back automatically to in-process TTL cache)
    redis_url: str = ""
    redis_key_prefix: str = "aegis:"
    cache_default_ttl_seconds: int = 60
    rbac_cache_ttl_seconds: int = 60
    analytics_cache_ttl_seconds: int = 60

    # Scanner limits
    scan_latency_samples: int = 5
    max_response_bytes: int = 524_288  # 512 KB
    request_timeout_seconds: int = 15
    max_redirects: int = 5
    max_concurrent_scans: int = 10
    scan_rate_limit_per_minute: int = 20

    # Threat intelligence
    virustotal_api_key: str = ""
    google_safe_browsing_api_key: str = ""

    # Reports
    report_retention_days: int = 30

    # OAuth & Native Auth
    google_client_id: str = ""
    google_client_secret: str = ""
    github_client_id: str = ""
    github_client_secret: str = ""
    frontend_url: str = "http://localhost:3000"
    backend_url: str = "http://localhost:8000"
    jwt_secret_key: str = ""
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 1440  # 1 day (24 hours)

    # Optional evidence-grounded AI provider (Azure OpenAI, Azure AI Foundry, GitHub Models, or OpenAI-compatible).
    ai_provider_api_key: str = ""
    ai_provider_base_url: str = "https://api.openai.com/v1"
    ai_model: str = "gpt-4o-mini"
    ai_provider_type: str = "auto"  # auto | azure_openai | azure_foundry | openai
    ai_azure_api_version: str = "2024-10-21"
    ai_azure_deployment: str = ""

    @property
    def cors_origins(self) -> List[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def virustotal_enabled(self) -> bool:
        return bool(self.virustotal_api_key)

    @property
    def safe_browsing_enabled(self) -> bool:
        return bool(self.google_safe_browsing_api_key)


@lru_cache(maxsize=2)
def _load_settings_for_env(_env_sig: tuple[int, int]) -> Settings:
    return Settings()


def _env_signature() -> tuple[int, int]:
    sig: list[int] = []
    for path in (_ENV_FILE, _ROOT_ENV_FILE):
        try:
            sig.append(path.stat().st_mtime_ns)
        except OSError:
            sig.append(0)
    return (sig[0], sig[1])


def get_settings() -> Settings:
    """Return Settings, automatically refreshing when .env files change on disk."""
    return _load_settings_for_env(_env_signature())


get_settings.cache_clear = _load_settings_for_env.cache_clear  # type: ignore[attr-defined]
