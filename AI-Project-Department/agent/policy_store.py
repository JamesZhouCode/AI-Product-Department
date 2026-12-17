"""政策库存储层（SQLite，纯标准库）。

与 atlas_store / finreport_store 并列，独立 policy.db：
- policies：一条政策一行，payload_json 存前端需要的全部字段（17 字段 + chain/level），
  常用检索列（chain/level/year/title/id）另列，便于筛选与去重；
- policy_pdfs：PDF 以 BLOB 存库，按 policy_id 关联。一份 PDF 可对应多条政策
  （用同一个 pdf_name + content），删除政策默认不删 PDF 文件，避免误伤共享原件；
- id 唯一：同名 id 再次导入视为更新（覆盖），不同 id 互不影响。

对外方法供 service.py 的政策 API 调用。
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY,
  chain TEXT NOT NULL DEFAULT '',
  level INTEGER NOT NULL DEFAULT 0,
  year TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  issuer TEXT NOT NULL DEFAULT '',
  doc_no TEXT NOT NULL DEFAULT '',
  pdf_name TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_policies_chain_level ON policies(chain, level);
CREATE TABLE IF NOT EXISTS policy_pdfs (
  pdf_name TEXT PRIMARY KEY,
  content BLOB NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  uploaded_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS policy_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
"""

# 前端 policyNewData.js 中每条政策实际使用的字段（按页面渲染需要）。
# 首屏从 payload_json 原样吐回，保证与硬编码时期的数据结构完全一致。
JSON_FIELDS = (
    "id", "chain", "level", "issuer", "title", "docNo", "year",
    "nature", "usage", "brief", "points", "credit", "scenes",
    "clauses", "pdf", "source", "regions", "timing", "city",
)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class PolicyStore:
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
        # SQLite 连接按需创建即开即关，无需长期持有。
        return None

    # ---- 配置（policy_meta，key-value） -----------------------------------

    def get_meta(self, key: str, default: str = "") -> str:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute("SELECT value FROM policy_meta WHERE key=?", (key,)).fetchone()
                return row["value"] if row else default
            finally:
                conn.close()

    def set_meta(self, key: str, value: str) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """INSERT INTO policy_meta (key, value) VALUES (?,?)
                       ON CONFLICT(key) DO UPDATE SET value=excluded.value""",
                    (key, str(value)),
                )
                conn.commit()
            finally:
                conn.close()

    def delete_meta(self, key: str) -> None:
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM policy_meta WHERE key=?", (key,))
                conn.commit()
            finally:
                conn.close()

    # ---- 读取 -------------------------------------------------------------

    def list_policies(self, chain: str = "") -> list[dict]:
        """返回前端可直接渲染的政策数组（字段与 policyNewData.js 一致）。"""
        with self._lock:
            conn = self._connect()
            try:
                if chain:
                    rows = conn.execute(
                        "SELECT payload_json FROM policies WHERE chain=? ORDER BY id", (chain,)
                    ).fetchall()
                else:
                    rows = conn.execute("SELECT payload_json FROM policies ORDER BY id").fetchall()
            finally:
                conn.close()
        result = []
        for row in rows:
            try:
                result.append(json.loads(row["payload_json"]))
            except (ValueError, TypeError):
                continue
        return result

    def stats(self) -> dict:
        with self._lock:
            conn = self._connect()
            try:
                by_chain = {}
                for row in conn.execute(
                    "SELECT chain, COUNT(*) AS n FROM policies GROUP BY chain"
                ):
                    by_chain[row["chain"]] = row["n"]
                total = conn.execute("SELECT COUNT(*) FROM policies").fetchone()[0]
                pdf_count = conn.execute("SELECT COUNT(*) FROM policy_pdfs").fetchone()[0]
            finally:
                conn.close()
        return {"total": total, "byChain": by_chain, "pdfs": pdf_count}

    def has_pdf(self, pdf_name: str) -> bool:
        if not pdf_name:
            return False
        with self._lock:
            conn = self._connect()
            try:
                return conn.execute(
                    "SELECT 1 FROM policy_pdfs WHERE pdf_name=?", (pdf_name,)
                ).fetchone() is not None
            finally:
                conn.close()

    def read_pdf(self, pdf_name: str):
        """返回 (content_bytes, size)；不存在返回 None。"""
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT content, size FROM policy_pdfs WHERE pdf_name=?", (pdf_name,)
                ).fetchone()
            finally:
                conn.close()
        if not row:
            return None
        return bytes(row["content"]), row["size"]

    def get_policy(self, policy_id: str):
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT payload_json FROM policies WHERE id=?", (policy_id,)
                ).fetchone()
            finally:
                conn.close()
        if not row:
            return None
        try:
            return json.loads(row["payload_json"])
        except (ValueError, TypeError):
            return None

    # ---- 写入 -------------------------------------------------------------

    def _normalize(self, payload: dict) -> tuple[str, dict]:
        """规整前端字段：数组字段保真，缺失字段补默认，去掉 None。"""
        clean = {}
        for field in JSON_FIELDS:
            value = payload.get(field)
            if value is None:
                continue
            clean[field] = value
        # 规范化数组字段：前端 points/scenes/regions 均为数组。
        for arr_field in ("points", "scenes", "regions"):
            value = clean.get(arr_field)
            if isinstance(value, str):
                clean[arr_field] = [x.strip() for x in value.split("、") if x.strip()] if arr_field == "regions" else [x.strip() for x in value.splitlines() if x.strip()]
            elif not isinstance(value, list):
                clean[arr_field] = []
        pid = str(clean.get("id") or "").strip()
        if not pid:
            raise ValueError("缺少 id")
        clean["id"] = pid
        return pid, clean

    def upsert_policy(self, payload: dict) -> dict:
        """新增或按 id 覆盖一条政策。"""
        pid, clean = self._normalize(payload)
        doc = json.dumps(clean, ensure_ascii=False)
        now = utc_now()
        try:
            level = int(clean.get("level") or 0)
        except (ValueError, TypeError):
            level = 0
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """INSERT INTO policies
                       (id, chain, level, year, title, issuer, doc_no, pdf_name, payload_json, updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(id) DO UPDATE SET
                         chain=excluded.chain, level=excluded.level, year=excluded.year,
                         title=excluded.title, issuer=excluded.issuer, doc_no=excluded.doc_no,
                         pdf_name=excluded.pdf_name, payload_json=excluded.payload_json,
                         updated_at=excluded.updated_at""",
                    (
                        pid,
                        str(clean.get("chain") or ""),
                        level,
                        str(clean.get("year") or ""),
                        str(clean.get("title") or ""),
                        str(clean.get("issuer") or ""),
                        str(clean.get("docNo") or ""),
                        str(clean.get("pdf") or ""),
                        doc,
                        now,
                    ),
                )
                conn.commit()
            finally:
                conn.close()
        return clean

    def upsert_many(self, payloads: list[dict]) -> dict:
        """批量导入：逐条覆盖，返回新增/更新计数。"""
        added = updated = 0
        with self._lock:
            conn = self._connect()
            try:
                for payload in payloads:
                    pid, clean = self._normalize(payload)
                    doc = json.dumps(clean, ensure_ascii=False)
                    try:
                        level = int(clean.get("level") or 0)
                    except (ValueError, TypeError):
                        level = 0
                    existed = conn.execute(
                        "SELECT 1 FROM policies WHERE id=?", (pid,)
                    ).fetchone()
                    conn.execute(
                        """INSERT INTO policies
                           (id, chain, level, year, title, issuer, doc_no, pdf_name, payload_json, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?)
                           ON CONFLICT(id) DO UPDATE SET
                             chain=excluded.chain, level=excluded.level, year=excluded.year,
                             title=excluded.title, issuer=excluded.issuer, doc_no=excluded.doc_no,
                             pdf_name=excluded.pdf_name, payload_json=excluded.payload_json,
                             updated_at=excluded.updated_at""",
                        (
                            pid,
                            str(clean.get("chain") or ""),
                            level,
                            str(clean.get("year") or ""),
                            str(clean.get("title") or ""),
                            str(clean.get("issuer") or ""),
                            str(clean.get("docNo") or ""),
                            str(clean.get("pdf") or ""),
                            doc,
                            utc_now(),
                        ),
                    )
                    if existed:
                        updated += 1
                    else:
                        added += 1
                conn.commit()
            finally:
                conn.close()
        return {"added": added, "updated": updated, "total": len(payloads)}

    def replace_all(self, payloads: list[dict], pdfs: dict[str, bytes]) -> dict:
        """整包替换：单事务清空 policies+policy_pdfs，再写入新的政策与 PDF。

        payloads 为政策 dict 列表，pdfs 为 {pdf_name: pdf_bytes}。
        任一环节失败整体回滚，原库不变。返回写入统计。
        """
        normalized: list[tuple[str, str, dict]] = []
        for payload in payloads:
            pid, clean = self._normalize(payload)
            normalized.append((pid, json.dumps(clean, ensure_ascii=False), clean))

        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute("DELETE FROM policies")
                conn.execute("DELETE FROM policy_pdfs")
                now = utc_now()
                for pid, doc, clean in normalized:
                    try:
                        level = int(clean.get("level") or 0)
                    except (ValueError, TypeError):
                        level = 0
                    conn.execute(
                        """INSERT INTO policies
                           (id, chain, level, year, title, issuer, doc_no, pdf_name, payload_json, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?)""",
                        (
                            pid,
                            str(clean.get("chain") or ""),
                            level,
                            str(clean.get("year") or ""),
                            str(clean.get("title") or ""),
                            str(clean.get("issuer") or ""),
                            str(clean.get("docNo") or ""),
                            str(clean.get("pdf") or ""),
                            doc,
                            now,
                        ),
                    )
                for name, content in pdfs.items():
                    pname = str(name or "").strip().replace("\\", "/")
                    if not pname or not content:
                        continue
                    conn.execute(
                        """INSERT INTO policy_pdfs (pdf_name, content, size, uploaded_at)
                           VALUES (?,?,?,?)
                           ON CONFLICT(pdf_name) DO UPDATE SET
                             content=excluded.content, size=excluded.size,
                             uploaded_at=excluded.uploaded_at""",
                        (pname, sqlite3.Binary(content), len(content), now),
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()
        return {
            "policies": len(normalized),
            "pdfs": len(pdfs),
            "byChain": {
                chain: sum(1 for _, _, c in normalized if c.get("chain") == chain)
                for chain in {c.get("chain") or "" for _, _, c in normalized}
            },
        }

    def put_pdf(self, pdf_name: str, content: bytes) -> dict:
        """新增或覆盖一份 PDF（按文件名）。"""
        name = str(pdf_name or "").strip().replace("\\", "/")
        if not name or not name.lower().endswith(".pdf"):
            raise ValueError("pdf_name 必须是非空且以 .pdf 结尾的文件名")
        if not content:
            raise ValueError("PDF 内容为空")
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """INSERT INTO policy_pdfs (pdf_name, content, size, uploaded_at)
                       VALUES (?,?,?,?)
                       ON CONFLICT(pdf_name) DO UPDATE SET
                         content=excluded.content, size=excluded.size,
                         uploaded_at=excluded.uploaded_at""",
                    (name, sqlite3.Binary(content), len(content), utc_now()),
                )
                conn.commit()
            finally:
                conn.close()
        return {"pdfName": name, "size": len(content), "overwritten": True}

    def delete_policy(self, policy_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute("DELETE FROM policies WHERE id=?", (policy_id,))
                conn.commit()
                return cur.rowcount > 0
            finally:
                conn.close()

    def clear_all(self) -> dict:
        """清空全部政策与 PDF（不可恢复）。返回删除条数。"""
        with self._lock:
            conn = self._connect()
            try:
                policies = conn.execute("SELECT COUNT(*) FROM policies").fetchone()[0]
                pdfs = conn.execute("SELECT COUNT(*) FROM policy_pdfs").fetchone()[0]
                conn.execute("DELETE FROM policies")
                conn.execute("DELETE FROM policy_pdfs")
                conn.execute("DELETE FROM policy_meta")
                conn.commit()
                return {"policies": policies, "pdfs": pdfs}
            finally:
                conn.close()

    def delete_pdf(self, pdf_name: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.execute("DELETE FROM policy_pdfs WHERE pdf_name=?", (pdf_name,))
                conn.commit()
                return cur.rowcount > 0
            finally:
                conn.close()

    def pdf_references(self, pdf_name: str) -> int:
        """还有多少条政策引用该 PDF（用于安全删除）。"""
        with self._lock:
            conn = self._connect()
            try:
                return conn.execute(
                    "SELECT COUNT(*) FROM policies WHERE pdf_name=?", (pdf_name,)
                ).fetchone()[0]
            finally:
                conn.close()
