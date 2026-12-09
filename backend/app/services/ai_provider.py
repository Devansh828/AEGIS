"""
app/services/ai_provider.py — Unified Azure OpenAI, Azure AI Foundry, GitHub Models, and OpenAI client.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Literal
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

import httpx

from app.config import get_settings

logger = logging.getLogger(__name__)

ProviderKind = Literal["azure_openai", "azure_foundry", "openai"]


class AIProviderError(Exception):
    """Raised when the configured AI model cannot be reached or returns invalid output."""


def ai_is_configured() -> bool:
    return bool((get_settings().ai_provider_api_key or "").strip())


def detect_provider_kind(base_url: str, configured_type: str = "auto") -> ProviderKind:
    mode = (configured_type or "auto").strip().lower()
    if mode in {"azure_openai", "azure_foundry", "openai"}:
        return mode  # type: ignore[return-value]

    host = (urlsplit(base_url).hostname or "").lower()
    if host.endswith(".openai.azure.com") or host.endswith(".cognitiveservices.azure.com"):
        return "azure_openai"
    if (
        host.endswith(".services.ai.azure.com")
        or host.endswith(".models.ai.azure.com")
        or host in {"models.inference.ai.azure.com", "models.github.ai"}
    ):
        return "azure_foundry"
    return "openai"


def build_chat_request(
    *,
    base_url: str,
    api_key: str,
    model: str,
    provider_type: str = "auto",
    azure_api_version: str = "2024-10-21",
    azure_deployment: str = "",
) -> tuple[str, dict[str, str], ProviderKind]:
    """Return ``(url, headers, provider_kind)`` after strict HTTPS/credential validation."""
    raw = (base_url or "").strip()
    parts = urlsplit(raw)
    if parts.scheme.lower() != "https" or not parts.hostname or parts.username or parts.password:
        raise AIProviderError("AI_PROVIDER_BASE_URL must be a valid HTTPS URL without embedded credentials.")

    kind = detect_provider_kind(raw, provider_type)
    path = parts.path.rstrip("/")
    query_pairs = parse_qsl(parts.query, keep_blank_values=True)
    host = parts.hostname.lower()

    if kind == "azure_openai":
        deployment = (azure_deployment or model or "gpt-4o-mini").strip()
        if "/chat/completions" not in path.lower():
            base_prefix = path.rstrip("/")
            path = f"{base_prefix}/openai/deployments/{quote(deployment, safe='')}/chat/completions"
        if not any(k.lower() == "api-version" for k, _ in query_pairs):
            query_pairs.append(("api-version", (azure_api_version or "2024-10-21").strip()))
        headers = {"api-key": api_key, "Content-Type": "application/json"}
    elif kind == "azure_foundry":
        if not path.lower().endswith("/chat/completions"):
            if host.endswith(".services.ai.azure.com"):
                if path.lower().endswith("/models") or "/api/projects/" in path.lower():
                    path = f"{path}/models/chat/completions" if not path.lower().endswith("/models") else f"{path}/chat/completions"
                elif not path.lower().endswith("/openai/v1"):
                    path = f"{path}/openai/v1/chat/completions"
                else:
                    path = f"{path}/chat/completions"
            else:
                path = f"{path}/chat/completions"
        if host in {"models.inference.ai.azure.com", "models.github.ai"}:
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        else:
            headers = {
                "Authorization": f"Bearer {api_key}",
                "api-key": api_key,
                "Content-Type": "application/json",
            }
    else:
        if not path.lower().endswith("/chat/completions"):
            path = f"{path}/chat/completions"
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

    final_url = urlunsplit((parts.scheme.lower(), parts.netloc, path, urlencode(query_pairs), ""))
    return final_url, headers, kind


def get_ai_status_summary() -> dict[str, Any]:
    s = get_settings()
    endpoint = (s.ai_provider_base_url or "").strip()
    parts = urlsplit(endpoint)
    kind = detect_provider_kind(endpoint, s.ai_provider_type)
    return {
        "configured": ai_is_configured(),
        "provider_type": kind,
        "endpoint_host": parts.hostname or "",
        "model": s.ai_azure_deployment or s.ai_model,
        "azure_api_version": s.ai_azure_api_version if kind == "azure_openai" else None,
    }


def _strip_json_fences(raw_text: str) -> str:
    cleaned = raw_text.strip()
    fence_match = re.match(r"^```(?:json)?\s*\n(.*?)\n```$", cleaned, flags=re.DOTALL | re.IGNORECASE)
    if fence_match:
        return fence_match.group(1).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        return cleaned[start : end + 1]
    return cleaned


_NEXT_GEN_MODEL_RE = re.compile(r"^(?:o\d|gpt-[5-9]|.*reasoning)", re.IGNORECASE)


def _uses_completion_tokens_only(model: str) -> bool:
    return bool(_NEXT_GEN_MODEL_RE.match((model or "").strip()))


def _candidate_chat_requests(
    *,
    base_url: str,
    api_key: str,
    model: str,
    provider_type: str,
    azure_api_version: str,
    azure_deployment: str,
) -> list[tuple[str, dict[str, str], ProviderKind]]:
    primary = build_chat_request(
        base_url=base_url,
        api_key=api_key,
        model=model,
        provider_type=provider_type,
        azure_api_version=azure_api_version,
        azure_deployment=azure_deployment,
    )
    candidates = [primary]
    parts = urlsplit((base_url or "").strip())
    host = (parts.hostname or "").lower()
    if primary[2] == "azure_foundry" and host.endswith(".services.ai.azure.com") and not parts.path.lower().endswith("/chat/completions"):
        origin = urlunsplit((parts.scheme.lower(), parts.netloc, parts.path.rstrip("/"), "", ""))
        candidates.append(
            build_chat_request(
                base_url=f"{origin}/models/chat/completions?api-version=2024-05-01-preview",
                api_key=api_key,
                model=model,
                provider_type="azure_foundry",
                azure_api_version=azure_api_version,
                azure_deployment=azure_deployment,
            )
        )
        candidates.append(
            build_chat_request(
                base_url=origin,
                api_key=api_key,
                model=model,
                provider_type="azure_openai",
                azure_api_version=azure_api_version,
                azure_deployment=azure_deployment,
            )
        )
    return candidates


async def chat_completion_text(
    *,
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.1,
    max_tokens: int = 900,
    timeout: float = 45.0,
    json_mode: bool = False,
) -> str:
    """Invoke Azure OpenAI, Azure AI Foundry, GitHub Models, or OpenAI chat completions."""
    s = get_settings()
    api_key = (s.ai_provider_api_key or "").strip()
    if not api_key:
        raise AIProviderError(
            "AI model is not configured. Set AI_PROVIDER_API_KEY, AI_PROVIDER_BASE_URL, and AI_MODEL in backend/.env."
        )

    candidates = _candidate_chat_requests(
        base_url=s.ai_provider_base_url,
        api_key=api_key,
        model=s.ai_model,
        provider_type=s.ai_provider_type,
        azure_api_version=s.ai_azure_api_version,
        azure_deployment=s.ai_azure_deployment,
    )
    kind = candidates[0][2]

    next_gen = _uses_completion_tokens_only(s.ai_model)
    body_template: dict[str, Any] = {
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if next_gen:
        body_template["max_completion_tokens"] = max(max_tokens * 2, 1100)
        body_template["reasoning_effort"] = "low"
    else:
        body_template["temperature"] = temperature
        body_template["max_tokens"] = max_tokens

    if json_mode:
        body_template["response_format"] = {"type": "json_object"}

    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            resp: httpx.Response | None = None
            for url, headers, cand_kind in candidates:
                kind = cand_kind
                body = dict(body_template)
                if cand_kind != "azure_openai":
                    body["model"] = s.ai_model
                for _attempt in range(5):
                    resp = await client.post(url, headers=headers, json=body)
                    if resp.status_code != 400:
                        break
                    err_text = resp.text.lower()
                    adjusted = False
                    if "max_tokens" in err_text and "max_completion_tokens" in err_text and "max_tokens" in body:
                        body.pop("max_tokens", None)
                        body["max_completion_tokens"] = max(max_tokens * 2, 1100)
                        adjusted = True
                    if "reasoning_effort" in err_text and "reasoning_effort" in body:
                        body.pop("reasoning_effort", None)
                        adjusted = True
                    if "temperature" in err_text and "temperature" in body:
                        body.pop("temperature", None)
                        adjusted = True
                    if "response_format" in err_text or ("json_object" in err_text and "response_format" in body):
                        body.pop("response_format", None)
                        adjusted = True
                    if not adjusted and "response_format" in body:
                        body.pop("response_format", None)
                        adjusted = True
                    if not adjusted:
                        break
                if resp.status_code != 404:
                    break
            assert resp is not None
            resp.raise_for_status()
            payload = resp.json()
        content = payload["choices"][0]["message"]["content"]
        if not isinstance(content, str) or not content.strip():
            raise AIProviderError("The configured AI model returned an empty completion.")
        return content.strip()
    except AIProviderError:
        raise
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
        logger.warning("AI provider call failed (kind=%s, error=%s)", kind, type(exc).__name__)
        raise AIProviderError(f"AI provider request failed ({type(exc).__name__}).") from exc


async def chat_completion_json(
    *,
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.1,
    max_tokens: int = 1000,
    timeout: float = 45.0,
) -> dict[str, Any]:
    raw = await chat_completion_text(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=timeout,
        json_mode=True,
    )
    cleaned = _strip_json_fences(raw)
    try:
        parsed = json.loads(cleaned)
        if not isinstance(parsed, dict):
            raise ValueError("Expected top-level JSON object")
        return parsed
    except (ValueError, TypeError) as exc:
        raise AIProviderError("AI model returned invalid JSON output.") from exc
