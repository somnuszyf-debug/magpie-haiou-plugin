from __future__ import annotations

import json
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any


SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'delivery',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    tokens INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS state (
    session_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (session_id, key)
);
CREATE TABLE IF NOT EXISTS model_switches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    from_model TEXT,
    to_model TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
"""


@dataclass(slots=True)
class SessionInfo:
    id: str
    model: str
    mode: str
    created_at: float
    updated_at: float
    metadata: dict[str, Any]


class SessionStore:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.path))
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def create(self, model: str, mode: str = "delivery", metadata: dict[str, Any] | None = None, session_id: str | None = None) -> SessionInfo:
        sid = session_id or uuid.uuid4().hex
        now = time.time()
        self.conn.execute(
            "INSERT INTO sessions(id, model, mode, created_at, updated_at, metadata) VALUES (?, ?, ?, ?, ?, ?)",
            (sid, model, mode, now, now, json.dumps(metadata or {}, ensure_ascii=False)),
        )
        self.conn.commit()
        return self.get(sid)

    def get(self, session_id: str) -> SessionInfo:
        row = self.conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        if row is None:
            raise KeyError(f"session not found: {session_id}")
        return SessionInfo(
            id=row["id"],
            model=row["model"],
            mode=row["mode"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            metadata=json.loads(row["metadata"] or "{}"),
        )

    def get_or_create(self, model: str, session_id: str | None = None, mode: str = "delivery") -> SessionInfo:
        if session_id:
            try:
                return self.get(session_id)
            except KeyError:
                return self.create(model, mode=mode, session_id=session_id)
        return self.create(model, mode=mode)

    def append(self, session_id: str, role: str, content: str, tokens: int = 0, metadata: dict[str, Any] | None = None) -> None:
        now = time.time()
        self.conn.execute(
            "INSERT INTO messages(session_id, role, content, tokens, created_at, metadata) VALUES (?, ?, ?, ?, ?, ?)",
            (session_id, role, content, int(tokens), now, json.dumps(metadata or {}, ensure_ascii=False)),
        )
        self.conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (now, session_id))
        self.conn.commit()

    def set_state(self, session_id: str, key: str, value: Any) -> None:
        self.conn.execute(
            "INSERT INTO state(session_id, key, value, updated_at) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(session_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (session_id, key, json.dumps(value, ensure_ascii=False), time.time()),
        )
        self.conn.commit()

    def get_state(self, session_id: str, key: str, default: Any = None) -> Any:
        row = self.conn.execute("SELECT value FROM state WHERE session_id = ? AND key = ?", (session_id, key)).fetchone()
        return json.loads(row["value"]) if row else default

    def summary(self, session_id: str, limit: int = 12, max_chars: int = 6000) -> str:
        rows = self.conn.execute(
            "SELECT role, content FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?",
            (session_id, int(limit)),
        ).fetchall()
        lines: list[str] = []
        for row in reversed(rows):
            content = row["content"].strip().replace("\x00", "")
            if len(content) > 1200:
                content = content[:1200] + "...[truncated]"
            lines.append(f"{row['role']}: {content}")
        text = "\n".join(lines)
        if len(text) > max_chars:
            text = text[-max_chars:]
        return text

    def switch_model(self, session_id: str, new_model: str, summary: str | None = None) -> str:
        info = self.get(session_id)
        text = summary if summary is not None else self.summary(session_id)
        self.conn.execute(
            "INSERT INTO model_switches(session_id, from_model, to_model, summary, created_at) VALUES (?, ?, ?, ?, ?)",
            (session_id, info.model, new_model, text, time.time()),
        )
        self.conn.execute("UPDATE sessions SET model = ?, updated_at = ? WHERE id = ?", (new_model, time.time(), session_id))
        self.conn.commit()
        return text

    def checkpoints(self, session_id: str) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT from_model, to_model, summary, created_at FROM model_switches WHERE session_id = ? ORDER BY id",
            (session_id,),
        ).fetchall()
        return [dict(row) for row in rows]
