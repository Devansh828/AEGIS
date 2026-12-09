"""
app/services/openapi_service.py — Parse and analyze OpenAPI specifications.

Spec cache
──────────
Parsed spec dicts are stored in a module-level LRU dict (_spec_cache) so that
the operation scan service can later validate that a submitted (method, path)
actually exists in the imported specification.  The cache holds at most
MAX_CACHED_SPECS entries; the oldest is evicted when the limit is reached.
"""
from __future__ import annotations

import json
import uuid
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse

import httpx
import yaml

from app.config import get_settings
from app.schemas import EndpointInfo, SpecAnalysisOut
from app.security.url_validation import resolve_and_validate, URLValidationError

settings = get_settings()
_MAX_SPEC_BYTES = 2_097_152  # 2 MB

# ── Spec cache ──────────────────────────────────────────────────────────────────
# Maps spec_id → {"raw": dict, "analysis": SpecAnalysisOut}
MAX_CACHED_SPECS = 100
_spec_cache: OrderedDict[str, Dict[str, Any]] = OrderedDict()


def _cache_spec(spec_id: str, raw: Dict[str, Any], analysis: SpecAnalysisOut) -> None:
    """Store spec in cache, evicting the oldest entry if necessary."""
    _spec_cache[spec_id] = {"raw": raw, "analysis": analysis}
    _spec_cache.move_to_end(spec_id)
    if len(_spec_cache) > MAX_CACHED_SPECS:
        _spec_cache.popitem(last=False)


def get_cached_spec(spec_id: str) -> Optional[Dict[str, Any]]:
    """Return cached spec entry or None if not found / expired."""
    entry = _spec_cache.get(spec_id)
    if entry:
        _spec_cache.move_to_end(spec_id)
    return entry


def find_operation(
    spec_dict: Dict[str, Any],
    method: str,
    path: str,
) -> Optional[Dict[str, Any]]:
    """
    Locate a specific operation in the raw spec dict.
    Returns the operation dict on success, or None if not found.
    """
    paths = spec_dict.get("paths", {})
    path_item = paths.get(path)
    if not isinstance(path_item, dict):
        return None
    return path_item.get(method.lower())


def _safe_yaml_load(content: str) -> Any:
    """Load YAML without enabling arbitrary object construction."""
    return yaml.safe_load(content)


def _parse_spec(
    data: Dict[str, Any],
    *,
    cache: bool = True,
    spec_url: Optional[str] = None,
) -> SpecAnalysisOut:
    spec_id = str(uuid.uuid4())

    # Support OpenAPI 3.x and Swagger 2.x
    info = data.get("info", {})
    title = info.get("title")
    version = info.get("version")

    # Base URL
    base_url = None
    if "servers" in data:
        servers = data["servers"]
        if servers and isinstance(servers, list):
            first_server = servers[0]
            if isinstance(first_server, dict):
                raw_url = first_server.get("url", "")
                # Resolve template variables if present
                server_vars = first_server.get("variables", {})
                if isinstance(server_vars, dict):
                    for var_name, var_info in server_vars.items():
                        if isinstance(var_info, dict) and "default" in var_info:
                            raw_url = raw_url.replace(f"{{{var_name}}}", str(var_info["default"]))
                base_url = raw_url
    elif "host" in data:
        scheme = (data.get("schemes") or ["https"])[0]
        base_url = f"{scheme}://{data['host']}{data.get('basePath', '')}"

    # If base_url is relative and we have a spec_url, resolve it against spec_url
    if spec_url:
        if not base_url:
            parsed_spec = urlparse(spec_url)
            base_url = f"{parsed_spec.scheme}://{parsed_spec.netloc}"
        elif not (base_url.startswith("http://") or base_url.startswith("https://")):
            base_url = urljoin(spec_url, base_url)

    # Global auth schemes
    auth_schemes: List[str] = []
    sec_defs = data.get("securityDefinitions") or data.get("components", {}).get("securitySchemes", {})
    auth_schemes = list(sec_defs.keys()) if sec_defs else []

    # Endpoints
    paths = data.get("paths", {})
    endpoints: List[EndpointInfo] = []
    deprecated_count = 0

    _methods = ["get", "post", "put", "patch", "delete", "head", "options", "trace"]

    for path, path_item in paths.items():
        if not isinstance(path_item, dict):
            continue
        for method in _methods:
            operation = path_item.get(method)
            if not operation or not isinstance(operation, dict):
                continue

            deprecated = operation.get("deprecated", False)
            if deprecated:
                deprecated_count += 1

            # Extract auth for this operation
            op_security = operation.get("security", data.get("security", []))
            op_auth = []
            if isinstance(op_security, list):
                for sec_req in op_security:
                    if isinstance(sec_req, dict):
                        op_auth.extend(sec_req.keys())

            # Responses
            raw_responses = operation.get("responses")
            responses: Dict[str, Any] = {}
            if isinstance(raw_responses, dict):
                for code, resp in raw_responses.items():
                    if isinstance(resp, dict):
                        responses[str(code)] = {
                            "description": resp.get("description", "") or "",
                        }
                    else:
                        responses[str(code)] = {
                            "description": str(resp),
                        }

            # Parameters
            raw_params = operation.get("parameters")
            safe_params: List[Dict[str, Any]] = (
                [p for p in raw_params if isinstance(p, dict)]
                if isinstance(raw_params, list)
                else []
            )

            # Request body
            raw_body = operation.get("requestBody")
            safe_body = raw_body if isinstance(raw_body, dict) else None

            endpoints.append(EndpointInfo(
                path=path,
                method=method.upper(),
                summary=operation.get("summary"),
                description=operation.get("description"),
                parameters=safe_params,
                request_body=safe_body,
                responses=responses,
                auth_schemes=op_auth or auth_schemes,
                deprecated=deprecated,
            ))

    analysis = SpecAnalysisOut(
        spec_id=spec_id,
        title=title,
        version=str(version) if version else None,
        base_url=base_url,
        endpoints=endpoints,
        auth_schemes=auth_schemes,
        total_endpoints=len(endpoints),
        deprecated_count=deprecated_count,
    )
    if cache:
        _cache_spec(spec_id, data, analysis)
    return analysis


def _normalize_spec_url(url: str) -> str:
    """Normalize common URL formats, such as GitHub web blob URLs to raw files."""
    cleaned = url.strip()
    if "github.com" in cleaned and "/blob/" in cleaned:
        cleaned = cleaned.replace("github.com", "raw.githubusercontent.com").replace("/blob/", "/")
    return cleaned


async def analyze_url(spec_url: str) -> SpecAnalysisOut:
    """Fetch a remote OpenAPI spec URL after SSRF validation."""
    normalized_url = _normalize_spec_url(spec_url)
    try:
        resolve_and_validate(normalized_url)
    except URLValidationError as exc:
        err_str = str(exc).lower()
        if any(term in err_str for term in ["loopback", "private", "disallowed ip", "reserved"]):
            raise ValueError(
                f"Spec URL rejected: {exc}. "
                "Localhost and private network URLs cannot be fetched directly via URL due to SSRF defenses. "
                "To test a local API, switch to the 'Upload file' tab and upload your OpenAPI JSON or YAML schema file directly."
            ) from exc
        raise ValueError(f"Spec URL rejected: {exc}") from exc

    async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
        resp = await client.get(normalized_url)
        resp.raise_for_status()
        content = resp.content[:_MAX_SPEC_BYTES].decode("utf-8", errors="replace")

    return _parse_from_text(content, normalized_url)


def analyze_upload(content: bytes, filename: str) -> SpecAnalysisOut:
    """Parse an uploaded spec file (JSON or YAML)."""
    if len(content) > _MAX_SPEC_BYTES:
        raise ValueError("Uploaded spec file exceeds 2 MB size limit.")
    text = content.decode("utf-8", errors="replace")
    return _parse_from_text(text, filename)


def _parse_from_text(text: str, source: str) -> SpecAnalysisOut:  # noqa: D401
    """Parse JSON or YAML spec text."""
    trimmed = text.strip()
    if (
        trimmed.startswith("<!DOCTYPE")
        or trimmed.startswith("<html")
        or "<html" in trimmed[:300].lower()
    ):
        raise ValueError(
            "The URL returned an HTML page (like a Swagger UI or interactive documentation page) "
            "rather than a raw JSON or YAML OpenAPI specification. "
            "Please provide the direct schema endpoint (e.g. ending in /openapi.json, /swagger.json, or /api-docs)."
        )

    data: Any
    if source.endswith(".yaml") or source.endswith(".yml"):
        data = _safe_yaml_load(text)
    else:
        # Try JSON first, fall back to YAML
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = _safe_yaml_load(text)

    if not isinstance(data, dict):
        raise ValueError("Specification could not be parsed as a JSON or YAML object.")

    spec_url = source if source.startswith("http://") or source.startswith("https://") else None
    return _parse_spec(data, spec_url=spec_url)
