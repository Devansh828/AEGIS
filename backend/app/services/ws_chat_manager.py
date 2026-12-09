"""In-memory WebSocket connection and presence manager for workspace Briefing chat."""
from __future__ import annotations

import asyncio
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket


@dataclass
class _ClientConnection:
    websocket: WebSocket
    user_id: str
    email: str
    name: str


class WorkspaceChatManager:
    """Manage room-scoped WebSocket connections and online presence."""

    def __init__(self) -> None:
        self._rooms: dict[str, list[_ClientConnection]] = defaultdict(list)
        self._lock = asyncio.Lock()

    def _presence_locked(self, workspace_id: str) -> list[dict[str, str]]:
        seen: dict[str, dict[str, str]] = {}
        for conn in self._rooms.get(workspace_id, ()):
            if conn.user_id not in seen:
                seen[conn.user_id] = {
                    "user_id": conn.user_id,
                    "email": conn.email,
                    "name": conn.name,
                }
        return list(seen.values())

    async def connect(
        self,
        workspace_id: str,
        websocket: WebSocket,
        user_id: str,
        email: str,
        name: str,
    ) -> list[dict[str, str]]:
        await websocket.accept()
        async with self._lock:
            self._rooms[workspace_id].append(
                _ClientConnection(websocket=websocket, user_id=user_id, email=email, name=name)
            )
            online = self._presence_locked(workspace_id)
        await self.broadcast(workspace_id, {"type": "presence", "online_users": online})
        return online

    async def disconnect(self, workspace_id: str, websocket: WebSocket) -> None:
        online: list[dict[str, str]] = []
        async with self._lock:
            room = self._rooms.get(workspace_id)
            if not room:
                return
            self._rooms[workspace_id] = [c for c in room if c.websocket is not websocket]
            if not self._rooms[workspace_id]:
                self._rooms.pop(workspace_id, None)
            else:
                online = self._presence_locked(workspace_id)
        if online:
            await self.broadcast(workspace_id, {"type": "presence", "online_users": online})

    async def get_online_user_ids(self, workspace_id: str) -> list[str]:
        async with self._lock:
            return [user["user_id"] for user in self._presence_locked(workspace_id)]

    async def broadcast(
        self,
        workspace_id: str,
        payload: dict[str, Any],
        exclude_websocket: WebSocket | None = None,
    ) -> None:
        async with self._lock:
            targets = [
                conn.websocket
                for conn in self._rooms.get(workspace_id, ())
                if conn.websocket is not exclude_websocket
            ]
        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                room = self._rooms.get(workspace_id)
                if room:
                    stale_set = set(stale)
                    self._rooms[workspace_id] = [c for c in room if c.websocket not in stale_set]
                    if not self._rooms[workspace_id]:
                        self._rooms.pop(workspace_id, None)


chat_manager = WorkspaceChatManager()
