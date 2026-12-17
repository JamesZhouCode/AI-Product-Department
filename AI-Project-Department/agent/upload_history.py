"""管理员上传数据时间台账（独立 SQLite 库，仅记录上传类型与时间）。

四类上传入口成功后各写一条记录：
  产业图谱数据 / 财报分析数据 / 政策库 / 行业报告
管理面板底部入口验证二级口令后可查询全部记录。
"""

from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

KIND_ATLAS = "产业图谱数据"
KIND_FINREPORT = "财报分析数据"
KIND_POLICY = "政策库"
KIND_REPORT = "行业报告"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS upload_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
)
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class UploadHistoryStore:
    """线程安全的上传记录存储；每次操作短连接，避免与其它库争锁。"""

    def __init__(self, db_path: str | Path) -> None:
        self._path = Path(db_path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        with self._connect() as conn:
            conn.execute(_SCHEMA)

    @contextmanager
    def _connect(self):
        conn = sqlite3.connect(str(self._path), timeout=15)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def record(self, kind: str, uploaded_at: str | None = None) -> dict:
        timestamp = uploaded_at or _utc_now()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "INSERT INTO upload_history(kind, uploaded_at) VALUES (?, ?)",
                (str(kind), timestamp),
            )
            row_id = cursor.lastrowid
        return {"id": row_id, "type": str(kind), "uploadedAt": timestamp}

    def list_all(self) -> list[dict]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, kind, uploaded_at FROM upload_history "
                "ORDER BY uploaded_at DESC, id DESC"
            ).fetchall()
        return [
            {"id": row["id"], "type": row["kind"], "uploadedAt": row["uploaded_at"]}
            for row in rows
        ]

    def close(self) -> None:
        # 每次操作使用短连接，无需持有连接。
        return None
