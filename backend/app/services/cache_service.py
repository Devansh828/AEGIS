"""
app/services/cache_service.py — Unified Redis + automatic in-process TTL cache & rate limiter.

Uses ``redis.asyncio`` whenever ``settings.redis_url`` is configured and reachable,
falling back transparently to a bounded in-memory TTL cache so local development,
tests, and single-worker deployments run with zero external infrastructure.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from typing import Any

from redis import asyncio as redis_async

from app.config import get_settings

logger = logging.getLogger(__name__)


class CacheService:
    """Async JSON cache and sliding rate limiter with Redis + in-memory fallback."""

    _MAX_MEMORY_ENTRIES = 2048

    def __init__(self) -> None:
        self._redis: redis_async.Redis | None = None
        self._memory: dict[str, tuple[float, Any]] = {}
        self._rate_buckets: dict[str, deque[float]] = {}
        self._lock = asyncio.Lock()
        self._warned_fallback = False

    @property
    def backend_mode(self) -> str:
        return "redis" if self._redis is not None else "memory"

    def _prefixed(self, key: str) -> str:
        prefix = get_settings().redis_key_prefix or "aegis:"
        return key if key.startswith(prefix) else f"{prefix}{key}"

    async def init(self) -> None:
        """Connect to Redis if configured; otherwise stay in in-memory mode."""
        settings = get_settings()
        redis_url = (settings.redis_url or "").strip()
        if not redis_url:
            self._redis = None
            logger.info("Cache initialized in in-memory mode (REDIS_URL not configured).")
            return

        try:
            client = redis_async.from_url(
                redis_url,
                decode_responses=True,
                socket_connect_timeout=1.5,
                socket_timeout=1.5,
                health_check_interval=30,
            )
            await client.ping()
            self._redis = client
            self._warned_fallback = False
            logger.info("Cache connected to Redis backend.")
        except Exception as exc:
            self._redis = None
            logger.warning("Redis unavailable (%s); using in-memory cache fallback.", type(exc).__name__)

    async def close(self) -> None:
        client = self._redis
        self._redis = None
        if client is not None:
            try:
                await client.aclose()
            except Exception:
                pass

    def _handle_redis_error(self, action: str, exc: Exception) -> None:
        if not self._warned_fallback:
            logger.warning("Redis %s failed (%s); falling back to in-memory cache.", action, type(exc).__name__)
            self._warned_fallback = True

    def _prune_memory_locked(self, now: float) -> None:
        expired = [k for k, (exp, _) in self._memory.items() if exp <= now]
        for k in expired:
            self._memory.pop(k, None)
        while len(self._memory) >= self._MAX_MEMORY_ENTRIES:
            oldest = next(iter(self._memory))
            self._memory.pop(oldest, None)

    async def get_json(self, key: str) -> Any | None:
        namespaced = self._prefixed(key)
        if self._redis is not None:
            try:
                raw = await self._redis.get(namespaced)
                if raw is None:
                    return None
                return json.loads(raw)
            except Exception as exc:
                self._handle_redis_error("get", exc)

        now = time.monotonic()
        async with self._lock:
            entry = self._memory.get(namespaced)
            if not entry:
                return None
            expires_at, value = entry
            if expires_at <= now:
                self._memory.pop(namespaced, None)
                return None
            return value

    async def set_json(self, key: str, value: Any, ttl_seconds: int | None = None) -> None:
        ttl = max(1, int(ttl_seconds or get_settings().cache_default_ttl_seconds))
        namespaced = self._prefixed(key)
        if self._redis is not None:
            try:
                serialized = json.dumps(value, default=str)
                await self._redis.set(namespaced, serialized, ex=ttl)
                return
            except Exception as exc:
                self._handle_redis_error("set", exc)

        now = time.monotonic()
        async with self._lock:
            self._prune_memory_locked(now)
            self._memory[namespaced] = (now + ttl, value)

    async def delete(self, *keys: str) -> None:
        if not keys:
            return
        namespaced = [self._prefixed(k) for k in keys if k]
        if self._redis is not None:
            try:
                await self._redis.delete(*namespaced)
            except Exception as exc:
                self._handle_redis_error("delete", exc)

        async with self._lock:
            for k in namespaced:
                self._memory.pop(k, None)

    async def delete_prefix(self, prefix: str) -> None:
        namespaced_prefix = self._prefixed(prefix)
        if self._redis is not None:
            try:
                batch: list[str] = []
                async for key in self._redis.scan_iter(match=f"{namespaced_prefix}*", count=100):
                    batch.append(key)
                    if len(batch) >= 100:
                        await self._redis.delete(*batch)
                        batch.clear()
                if batch:
                    await self._redis.delete(*batch)
            except Exception as exc:
                self._handle_redis_error("delete_prefix", exc)

        async with self._lock:
            matching = [k for k in self._memory if k.startswith(namespaced_prefix)]
            for k in matching:
                self._memory.pop(k, None)

    async def clear(self) -> None:
        async with self._lock:
            self._memory.clear()
            self._rate_buckets.clear()
        if self._redis is not None:
            await self.delete_prefix("")

    async def check_rate_limit(self, bucket: str, limit: int, window_seconds: int = 60) -> tuple[bool, int]:
        """Return ``(allowed, remaining)`` for a fixed/sliding window bucket."""
        if limit <= 0:
            return True, limit
        namespaced = self._prefixed(f"rl:{bucket}")
        if self._redis is not None:
            try:
                async with self._redis.pipeline(transaction=True) as pipe:
                    pipe.incr(namespaced)
                    pipe.ttl(namespaced)
                    count, ttl = await pipe.execute()
                if ttl is None or int(ttl) < 0:
                    await self._redis.expire(namespaced, window_seconds)
                count_int = int(count)
                return count_int <= limit, max(0, limit - count_int)
            except Exception as exc:
                self._handle_redis_error("rate_limit", exc)

        now = time.monotonic()
        cutoff = now - window_seconds
        async with self._lock:
            dq = self._rate_buckets.setdefault(namespaced, deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= limit:
                return False, 0
            dq.append(now)
            return True, max(0, limit - len(dq))

    # ── Domain Key & Invalidation Helpers ───────────────────────────────────────

    @staticmethod
    def rbac_key(workspace_id: str, user_id: str) -> str:
        return f"rbac:v1:{workspace_id}:{user_id}"

    async def invalidate_workspace_rbac(self, workspace_id: str) -> None:
        await self.delete_prefix(f"rbac:v1:{workspace_id}:")

    async def invalidate_workspace_caches(self, workspace_id: str) -> None:
        await self.delete(
            f"ws:members:{workspace_id}",
            f"ws:projects:{workspace_id}",
            f"ws:apis:{workspace_id}",
            f"ws:incidents:{workspace_id}",
            f"ws:tasks:{workspace_id}",
            f"ws:e2ee_keys:{workspace_id}",
            f"ws:schedules:{workspace_id}",
        )
        await self.delete_prefix(f"rbac:v1:{workspace_id}:")
        await self.delete_prefix(f"ws:analytics:{workspace_id}:")
        await self.delete_prefix("ws:list:")
        await self.delete_prefix("ws:invites:")

    async def invalidate_user_caches(self, user_id: str) -> None:
        await self.delete(f"auth:me:{user_id}", f"ws:list:{user_id}")
        await self.delete_prefix("ws:invites:")

    async def invalidate_scan_caches(
        self,
        scan_id: str,
        workspace_id: str | None = None,
    ) -> None:
        await self.delete(
            f"scan:detail:{scan_id}",
            f"scan:findings:{scan_id}",
            f"scan:viz:{scan_id}",
        )
        await self.delete_prefix("history:")
        if workspace_id:
            await self.delete_prefix(f"ws:analytics:{workspace_id}:")


cache = CacheService()
