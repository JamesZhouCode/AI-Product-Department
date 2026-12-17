"""行业研究报告存储层（SQLite，纯标准库）。

与 atlas_store / finreport_store / policy_store 并列，独立 report.db：
- industry_reports：一份上传的行研报告 PDF 一行；
  parsed_json 存前端解析后的结构化正文（篇/章/节/小节/段落），
  pdf BLOB 存原件，供下载与核对；
- 同一产业可导入多份，行研报告页按上传时间取最新一份展示；
- 删除后行研报告页对应内容一并移除（页面读取不到最新报告即视为未导入）。

对外方法供 service.py 的行业报告 API 调用。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS industry_reports (
  id TEXT PRIMARY KEY,
  industry TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  page_count INTEGER NOT NULL DEFAULT 0,
  file_size INTEGER NOT NULL DEFAULT 0,
  parsed_json TEXT NOT NULL DEFAULT '{}',
  pdf BLOB NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_industry_reports_industry
  ON industry_reports(industry, uploaded_at);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _summary(row) -> dict:
    return {
        "id": row["id"],
        "industry": row["industry"],
        "fileName": row["file_name"],
        "title": row["title"],
        "pageCount": row["page_count"],
        "fileSize": row["file_size"],
        "uploadedAt": row["uploaded_at"],
    }


class ReportStore:
    def __init__(self, path):
        self._path = str(path)
        self._lock = threading.RLock()
        Path(self._path).parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            conn = self._connect()
            try:
                conn.executescript(SCHEMA)
                conn.commit()
            finally:
                conn.close()

    def _connect(self):
        conn = sqlite3.connect(self._path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    def close(self):
        # 连接按需创建即开即关，无需长期持有。
        return None

    # ---- 写入 -------------------------------------------------------------

    def add_report(
        self,
        industry: str,
        file_name: str,
        title: str,
        page_count: int,
        parsed: dict,
        pdf_bytes: bytes,
    ) -> dict:
        report_id = uuid.uuid4().hex[:16]
        uploaded_at = utc_now()
        parsed_text = json.dumps(parsed or {}, ensure_ascii=False)
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """INSERT INTO industry_reports
                       (id, industry, file_name, title, page_count, file_size,
                        parsed_json, pdf, uploaded_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        report_id,
                        industry,
                        file_name,
                        title,
                        int(page_count or 0),
                        len(pdf_bytes or b""),
                        parsed_text,
                        sqlite3.Binary(pdf_bytes or b""),
                        uploaded_at,
                    ),
                )
                conn.commit()
                row = conn.execute(
                    "SELECT * FROM industry_reports WHERE id=?", (report_id,)
                ).fetchone()
                return _summary(row)
            finally:
                conn.close()

    def delete_report(self, report_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                cursor = conn.execute("DELETE FROM industry_reports WHERE id=?", (str(report_id),))
                conn.commit()
                return cursor.rowcount > 0
            finally:
                conn.close()

    # ---- 读取 -------------------------------------------------------------

    def list_reports(self, industry: str = "") -> list[dict]:
        with self._lock:
            conn = self._connect()
            try:
                if industry:
                    rows = conn.execute(
                        """SELECT id, industry, file_name, title, page_count, file_size, uploaded_at
                           FROM industry_reports WHERE industry=?
                           ORDER BY uploaded_at DESC, rowid DESC""",
                        (industry,),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """SELECT id, industry, file_name, title, page_count, file_size, uploaded_at
                           FROM industry_reports
                           ORDER BY uploaded_at DESC, rowid DESC"""
                    ).fetchall()
                return [_summary(row) for row in rows]
            finally:
                conn.close()

    def latest_report(self, industry: str) -> dict | None:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    """SELECT * FROM industry_reports WHERE industry=?
                       ORDER BY uploaded_at DESC, rowid DESC LIMIT 1""",
                    (industry,),
                ).fetchone()
                if not row:
                    return None
                try:
                    parsed = json.loads(row["parsed_json"] or "{}")
                except (ValueError, TypeError):
                    parsed = {}
                payload = _summary(row)
                payload["parsed"] = parsed
                return payload
            finally:
                conn.close()

    def get_pdf(self, report_id: str) -> tuple[bytes, str] | None:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT file_name, pdf FROM industry_reports WHERE id=?",
                    (str(report_id),),
                ).fetchone()
                if not row:
                    return None
                return bytes(row["pdf"] or b""), str(row["file_name"] or "")
            finally:
                conn.close()

    def stats(self) -> dict:
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    "SELECT industry, COUNT(*) AS n FROM industry_reports GROUP BY industry"
                ).fetchall()
                return {
                    "total": sum(int(row["n"]) for row in rows),
                    "byIndustry": {row["industry"]: int(row["n"]) for row in rows},
                }
            finally:
                conn.close()
