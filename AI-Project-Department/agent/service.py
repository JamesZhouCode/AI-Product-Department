"""产业链图谱 · 管理员上传数据服务（标准库 HTTP + SQLite，零第三方依赖）。

路由：
  GET    /api/health                      库状态 + 各产业组统计（兼容链知智答探测）
  PUT    /api/atlas/file?industry=&name=&kind=   上传 Excel 原件（raw body），同名覆盖
  POST   /api/atlas/file/<id>/data        写入解析结果 {"data": {...}, "details": {...}}
  GET    /api/atlas/data?industry=        合并后的数据源（后上传者覆盖先上传者）
  GET    /api/atlas/files?industry=       文件清单
  GET    /api/atlas/file/<id>/content     下载 Excel 原件
  DELETE /api/atlas/file/<id>             删除单个文件（整行归档进回收站，可恢复）
  DELETE /api/atlas/group?industry=       清空某产业组全部上传数据（同样归档进回收站）
  GET    /api/atlas/trash?industry=       回收站列表（最近删除的文件）
  POST   /api/atlas/trash/<id>/restore    从回收站恢复某份文件
  DELETE /api/atlas/trash/<id>            彻底删除回收站里的一条记录
  DELETE /api/atlas/trash?industry=       清空某产业组的回收站

政策库（独立 policy.db）：
  GET    /api/policies?chain=             政策列表（按赛道），前端政策页数据源
  GET    /api/policies/stats              政策库统计
  GET    /api/policies/pdf?name=          下载政策原文 PDF（按文件名，同名去重）
  POST   /api/policies                    新增/更新一条政策（JSON，需 token）
  POST   /api/policies/batch              批量导入政策（JSON 数组，需 token）
  PUT    /api/policies/pdf?name=          上传政策 PDF（raw body，需 token）
  DELETE /api/policies/<id>?deletePdf=1   删除一条政策（默认保留 PDF，需 token）

启动：python agent/service.py（默认 127.0.0.1:8787）
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import sys
import tempfile
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from atlas_store import (  # noqa: E402
    TRASH_RETENTION_DAYS,
    AtlasStore,
    normalize_group,
    utc_now,
)
from finreport_store import FinReportStore, normalize_chain_code  # noqa: E402
from finreport_zip_importer import (  # noqa: E402
    FinReportZipImportManager,
    MAX_ZIP_UPLOAD_BYTES,
    cleanup_stale_temp_zips,
    get_upload_tmp_dir,
)
from static_site import StaticSite  # noqa: E402
from policy_store import PolicyStore  # noqa: E402
from policy_zip_importer import (  # noqa: E402
    PolicyZipImportManager,
    MAX_ZIP_UPLOAD_BYTES as POLICY_MAX_ZIP_UPLOAD_BYTES,
)

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = os.environ.get("ATLAS_DB") or str(BASE_DIR / "data" / "atlas.db")
FINREPORT_DB_PATH = os.environ.get("FINREPORT_DB") or str(BASE_DIR / "data" / "finreport.db")
POLICY_DB_PATH = os.environ.get("POLICY_DB") or str(BASE_DIR / "data" / "policy.db")
HOST = os.environ.get("AGENT_HOST") or "127.0.0.1"
PORT = int(os.environ.get("AGENT_PORT") or "8787")
MAX_BODY = 512 * 1024 * 1024
# 设置后上传/删除需带 X-Atlas-Token；默认内网演示不校验。
TOKEN = os.environ.get("ATLAS_TOKEN") or ""

# 前端静态目录：容器内为 /app/dist；本地未显式指定时自动取 frontend/dist（存在则顺带托管）
STATIC_ROOT = os.environ.get("STATIC_ROOT") or ""
if not STATIC_ROOT:
    _candidate = BASE_DIR.parent / "frontend" / "dist"
    STATIC_ROOT = str(_candidate) if (_candidate / "index.html").is_file() else ""
STATIC_SITE = StaticSite(STATIC_ROOT) if STATIC_ROOT else None

# /api/health 返回的产业组标签（code 即 industryGroupFor 的三个组 id）。
INDUSTRY_LABELS = {
    "integrated-circuit": "集成电路",
    "storage": "储能产业",
    "compute": "算力产业",
}

_FILE_ID_RE = re.compile(r"^/api/atlas/file/(\d+)(/data|/content)?$")
_TRASH_ID_RE = re.compile(r"^/api/atlas/trash/(\d+)(/restore)?$")
_FINREPORT_COMP_RE = re.compile(r"^/api/finreport/companies/([^/]+)(/checks)?$")
_FINREPORT_CHAIN_RE = re.compile(r"^/api/finreport/chains/([^/]+)/overview$")
_FINREPORT_JOB_RE = re.compile(r"^/api/finreport/import/jobs/([A-Za-z0-9_-]+)$")
_POLICY_ID_RE = re.compile(r"^/api/policies/([^/]+)$")
_POLICY_JOB_RE = re.compile(r"^/api/policies/import/jobs/([A-Za-z0-9_-]+)$")


class AtlasServiceHandler(BaseHTTPRequestHandler):
    server_version = "AtlasDataService/1.0"
    protocol_version = "HTTP/1.1"
    store: AtlasStore = None  # 由 serve() 注入
    finreport_store: FinReportStore | None = None  # 由 serve() 注入
    finreport_importer: FinReportZipImportManager = FinReportZipImportManager()
    policy_store: PolicyStore | None = None  # 由 serve() 注入
    policy_importer: PolicyZipImportManager = PolicyZipImportManager()

    # ---- 基础工具 ---------------------------------------------------------

    def log_message(self, fmt, *args):  # 精简日志：时间 + 请求行（避免 stdout 断管拖垮请求）
        try:
            sys.stdout.write("[%s] %s\n" % (utc_now(), fmt % args))
            sys.stdout.flush()
        except OSError:
            pass

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        # 合并数据源含数万条关系，未压缩可达上百 MB；浏览器自带解压，
        # 压缩后通常只剩 1/5 ~ 1/10，首屏拉取时间大幅下降。
        accepts_gzip = "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
        compressed = accepts_gzip and len(body) >= 4096
        if compressed:
            body = gzip.compress(body, 6)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, status, body, file_name):
        from urllib.parse import quote

        safe_name = re.sub(r'["\\\r\n]', "", file_name)
        self.send_response(status)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(body)))
        # HTTP 头只允许 latin-1：ASCII 兜底名 + RFC 5987 编码的 UTF-8 原名（quote 后纯 ASCII）。
        ascii_fallback = safe_name.encode("ascii", "ignore").decode() or "download.xlsx"
        self.send_header(
            "Content-Disposition",
            'attachment; filename="%s"; filename*=UTF-8\'\'%s'
            % (ascii_fallback, quote(safe_name)),
        )
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return b""
        if length > MAX_BODY:
            raise ValueError(f"请求体过大（{length} 字节，上限 {MAX_BODY}）")
        chunks = []
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 1024 * 1024))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def _check_token(self):
        """ATLAS_TOKEN 未设置时放行；设置后要求请求头匹配。"""
        if not TOKEN:
            return True
        provided = self.headers.get("X-Atlas-Token") or ""
        if provided == TOKEN:
            return True
        self._send_json(401, {"error": "缺少或错误的 X-Atlas-Token"})
        return False

    def _query(self):
        parsed = urlparse(self.path)
        params = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
        return parsed.path, params

    # ---- 路由 -------------------------------------------------------------

    def do_GET(self):
        path, params = self._query()
        try:
            if path == "/api/health":
                return self._handle_health()
            # ---- 政策库（独立 policy.db） ----
            if path == "/api/policies":
                return self._handle_policy_list(params)
            if path == "/api/policies/stats":
                return self._handle_policy_stats()
            if path == "/api/policies/pdf":
                return self._handle_policy_pdf_download(params)
            policy_job = _POLICY_JOB_RE.match(path)
            if policy_job:
                return self._handle_policy_import_job(policy_job.group(1))
            if path == "/api/atlas/data":
                return self._handle_data(params)
            if path == "/api/atlas/files":
                return self._handle_files(params)
            if path == "/api/atlas/offchain-relations":
                return self._handle_offchain_relations(params)
            if path == "/api/atlas/trash":
                return self._handle_trash_list(params)
            match = _FILE_ID_RE.match(path)
            if match and match.group(2) == "/content":
                return self._handle_file_content(int(match.group(1)))
            # ---- 财报分析（SQLite 结构化库） ----
            if path == "/api/finreport/chains":
                return self._handle_finreport_chains(params)
            if path == "/api/finreport/companies":
                return self._handle_finreport_companies(params)
            if path == "/api/finreport/search":
                return self._handle_finreport_search(params)
            if path == "/api/finreport/index":
                return self._handle_finreport_index(params)
            if path == "/api/finreport/admin/summary":
                return self._handle_finreport_admin_summary(params)
            fr_job = _FINREPORT_JOB_RE.match(path)
            if fr_job:
                return self._handle_finreport_import_job(fr_job.group(1))
            if path == "/api/finreport/statement-averages":
                return self._handle_finreport_statement_averages(params, is_post=False)
            fr_chain = _FINREPORT_CHAIN_RE.match(path)
            if fr_chain:
                return self._handle_finreport_overview(unquote(fr_chain.group(1)), params)
            fr_comp = _FINREPORT_COMP_RE.match(path)
            if fr_comp:
                code = unquote(fr_comp.group(1))
                if fr_comp.group(2) == "/checks":
                    return self._handle_finreport_checks(code, params)
                return self._handle_finreport_company(code, params)
            # 非 /api 路径交给静态前端（Range 分片、gzip、ETag 由 StaticSite 处理）
            if (
                not path.startswith("/api/")
                and STATIC_SITE is not None
                and STATIC_SITE.serve(self, path)
            ):
                return None
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001 —— 统一兜底返回 JSON 错误
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def do_HEAD(self):
        path, _ = self._query()
        if not path.startswith("/api/") and STATIC_SITE is not None and STATIC_SITE.serve(self, path):
            return None
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_PUT(self):
        path, params = self._query()
        try:
            if path == "/api/atlas/file":
                return self._handle_upload(params)
            if path == "/api/policies/pdf":
                return self._handle_policy_pdf_upload(params)
            if path == "/api/finreport/workbook":
                return self._handle_finreport_upload(params)
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def do_POST(self):
        path, params = self._query()
        try:
            if path == "/api/finreport/import/zip":
                return self._handle_finreport_zip_replace(params)
            if path == "/api/finreport/statement-averages":
                return self._handle_finreport_statement_averages(params, is_post=True)
            if path == "/api/policies":
                return self._handle_policy_save(single=True)
            if path == "/api/policies/batch":
                return self._handle_policy_save(single=False)
            if path == "/api/policies/import/zip":
                return self._handle_policy_zip_replace(params)
            match = _FILE_ID_RE.match(path)
            if match and match.group(2) == "/data":
                return self._handle_payload(int(match.group(1)))
            trash = _TRASH_ID_RE.match(path)
            if trash and trash.group(2) == "/restore":
                return self._handle_trash_restore(int(trash.group(1)))
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def do_DELETE(self):
        path, params = self._query()
        try:
            if path == "/api/policies/all":
                return self._handle_policy_clear_all(params)
            match_policy = _POLICY_ID_RE.match(path)
            if match_policy:
                return self._handle_policy_delete(unquote(match_policy.group(1)), params)
            if path == "/api/atlas/group":
                return self._handle_delete_group(params)
            if path == "/api/atlas/trash":
                return self._handle_trash_purge_all(params)
            trash = _TRASH_ID_RE.match(path)
            if trash and not trash.group(2):
                return self._handle_trash_purge(int(trash.group(1)))
            if path == "/api/finreport/admin/chain":
                return self._handle_finreport_clear_chain(params)
            match = _FILE_ID_RE.match(path)
            if match and not match.group(2):
                return self._handle_delete(int(match.group(1)))
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    # ---- 处理器 -----------------------------------------------------------

    def _handle_health(self):
        stats = self.store.group_stats()
        industries = []
        for code, label in INDUSTRY_LABELS.items():
            entry = stats.get(code)
            industries.append(
                {
                    "code": code,
                    "label": label,
                    "fileCount": entry["files"] if entry else 0,
                    "companyCount": entry["companies"] if entry else 0,
                }
            )
        total = sum(item["companyCount"] for item in industries)
        payload = {
            "status": "ok",
            "service": "atlas-data",
            "generatedAt": utc_now(),
            "industries": industries,
            "atlas": {"files": sum(i["fileCount"] for i in industries), "companies": total},
        }
        if self.finreport_store is not None:
            fr_stats = self.finreport_store.stats()
            payload["finreport"] = {
                "companies": fr_stats["companies"],
                "periods": fr_stats["periods"],
                "chains": len(fr_stats["chains"]),
            }
        if self.policy_store is not None:
            payload["policies"] = self.policy_store.stats()
        return self._send_json(200, payload)

    def _handle_upload(self, params):
        if not self._check_token():
            return None
        industry = params.get("industry") or ""
        name = unquote(params.get("name") or "")
        if not industry or not name:
            return self._send_json(400, {"error": "缺少 industry 或 name 参数"})
        body = self._read_body()
        file_id = self.store.upsert_file(
            industry,
            name,
            unquote(params.get("kind") or ""),
            body,
            payload=None,
        )
        return self._send_json(
            200,
            {
                "fileId": file_id,
                "fileName": name,
                "size": len(body),
                "overwritten": True,
                "message": "原件已落库（同名文件已覆盖）",
            },
        )

    def _handle_payload(self, file_id):
        if not self._check_token():
            return None
        body = self._read_body()
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as failure:
            return self._send_json(400, {"error": f"payload 不是合法 JSON：{failure}"})
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
            return self._send_json(400, {"error": "payload 需包含 data 对象"})
        if not self.store.write_payload(file_id, payload):
            return self._send_json(404, {"error": f"文件 {file_id} 不存在，请先上传原件"})
        merged = self.store.read_merged_by_file_id(file_id)
        return self._send_json(
            200,
            {
                "fileId": file_id,
                "saved": True,
                "industryId": merged["industryId"] if merged else None,
                "message": "解析数据已落库（整包覆盖）",
            },
        )

    def _handle_data(self, params):
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        # trim=1：按展示口径裁剪（关系只留链内、详情不随包），首屏专用。
        trim = str(params.get("trim") or "").lower() in ("1", "true", "yes")
        merged = self.store.read_merged(industry, trim=trim)
        if not merged:
            return self._send_json(200, {"version": 3, "industryId": normalize_group(industry), "data": None})
        return self._send_json(200, merged)

    def _handle_files(self, params):
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        return self._send_json(
            200, {"industryId": normalize_group(industry), "files": self.store.list_files(industry)}
        )

    def _handle_offchain_relations(self, params):
        """选中企业时展开的链外供销对端（trim 首屏包不带的那些关系）。

        参数：industry（产业组 id）、company（在链企业名称）、limit（可选，默认 600）。
        """
        industry = params.get("industry") or ""
        company = params.get("company") or ""
        if not industry or not company:
            return self._send_json(400, {"error": "缺少 industry 或 company 参数"})
        limit = params.get("limit")
        result = self.store.offchain_relations(
            industry, company, limit=int(limit) if str(limit or "").isdigit() else 600
        )
        return self._send_json(
            200,
            {
                "industryId": normalize_group(industry),
                **(result or {"company": company, "relations": [], "peerCount": 0, "total": 0}),
            },
        )

    def _handle_file_content(self, file_id):
        record = self.store.read_file_content(file_id)
        if not record:
            return self._send_json(404, {"error": f"文件 {file_id} 不存在"})
        name, content = record
        return self._send_bytes(200, content, name)

    def _handle_delete(self, file_id):
        if not self._check_token():
            return None
        group = self.store.file_group(file_id)
        archived = self.store.delete_file(file_id) if group else None
        if not archived:
            return self._send_json(404, {"error": f"文件 {file_id} 不存在"})
        merged = self.store.read_merged(group)
        files = (merged or {}).get("files") or []
        companies = ((merged or {}).get("data") or {}).get("companies") or []
        return self._send_json(
            200,
            {
                "deleted": True,
                "fileId": file_id,
                "trashId": archived["trashId"],
                "fileName": archived["fileName"],
                "industryId": group,
                "remainingFiles": len(files),
                "companyCount": len(companies),
                "cleared": bool((merged or {}).get("cleared")),
                "restorable": True,
                "message": "已移入回收站，可在「最近删除」里恢复",
            },
        )

    def _handle_delete_group(self, params):
        if not self._check_token():
            return None
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        deleted = self.store.delete_group(industry)
        return self._send_json(
            200,
            {
                "deleted": deleted,
                "industryId": normalize_group(industry),
                "restorable": True,
                "message": f"已移入回收站 {deleted} 份文件，可在「最近删除」里恢复",
            },
        )

    # ---- 回收站 -----------------------------------------------------------

    def _handle_trash_list(self, params):
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        group = normalize_group(industry)
        items = self.store.list_deleted(group)
        return self._send_json(
            200,
            {
                "industryId": group,
                "retentionDays": TRASH_RETENTION_DAYS,
                "files": items,
                "count": len(items),
            },
        )

    def _handle_trash_restore(self, trash_id):
        if not self._check_token():
            return None
        restored = self.store.restore_file(trash_id)
        if not restored:
            return self._send_json(404, {"error": f"回收站记录 {trash_id} 不存在"})
        merged = self.store.read_merged(restored["industryGroup"])
        companies = ((merged or {}).get("data") or {}).get("companies") or []
        return self._send_json(
            200,
            {
                "restored": True,
                "fileId": restored["fileId"],
                "fileName": restored["fileName"],
                "industryId": restored["industryGroup"],
                "overwrote": restored["overwrote"],
                "companyCount": len(companies),
                "remainingFiles": len((merged or {}).get("files") or []),
            },
        )

    def _handle_trash_purge(self, trash_id):
        if not self._check_token():
            return None
        if not self.store.purge_deleted(trash_id):
            return self._send_json(404, {"error": f"回收站记录 {trash_id} 不存在"})
        return self._send_json(200, {"purged": True, "trashId": trash_id})

    def _handle_trash_purge_all(self, params):
        if not self._check_token():
            return None
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        purged = self.store.purge_all_deleted(industry)
        return self._send_json(
            200,
            {"purged": purged, "industryId": normalize_group(industry)},
        )


    # ---- 政策库 SQLite 处理器 ---------------------------------------------

    def _require_policy(self):
        if self.policy_store is None:
            self._send_json(503, {"error": "政策数据库服务未初始化"})
            return False
        return True

    def _handle_policy_list(self, params):
        if not self._require_policy():
            return None
        chain = unquote(params.get("chain") or "").strip()
        policies = self.policy_store.list_policies(chain)
        return self._send_json(200, {"policies": policies, "total": len(policies)})

    def _handle_policy_stats(self):
        if not self._require_policy():
            return None
        return self._send_json(200, self.policy_store.stats())

    def _handle_policy_pdf_download(self, params):
        if not self._require_policy():
            return None
        name = unquote(params.get("name") or "").strip().replace("\\", "/")
        record = self.policy_store.read_pdf(name)
        if not record:
            return self._send_json(404, {"error": f"未找到政策原文：{name}"})
        content, size = record
        # PDF 用 inline 展示（PdfViewer 走 fetch + blob），下载由前端另存。
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(content)

    def _handle_policy_pdf_upload(self, params):
        if not self._check_token() or not self._require_policy():
            return None
        name = unquote(params.get("name") or "").strip().replace("\\", "/")
        body = self._read_body()
        if not body or not body.startswith(b"%PDF"):
            return self._send_json(400, {"error": "上传内容不是有效 PDF（缺少 %PDF 文件头）"})
        try:
            res = self.policy_store.put_pdf(name, body)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        return self._send_json(200, {"saved": True, **res, "message": "PDF 已入库"})

    def _handle_policy_save(self, single: bool):
        if not self._check_token() or not self._require_policy():
            return None
        body = self._read_body()
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as failure:
            return self._send_json(400, {"error": f"请求体不是合法 JSON：{failure}"})
        if single:
            if not isinstance(payload, dict):
                return self._send_json(400, {"error": "单条导入需要 JSON 对象"})
            try:
                saved = self.policy_store.upsert_policy(payload)
            except ValueError as exc:
                return self._send_json(400, {"error": str(exc)})
            return self._send_json(200, {"saved": True, "id": saved["id"], "message": "政策已保存"})
        if not isinstance(payload, list):
            return self._send_json(400, {"error": "批量导入需要 JSON 数组"})
        try:
            res = self.policy_store.upsert_many(payload)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        return self._send_json(200, {"saved": True, **res, "message": "批量导入完成"})

    def _handle_policy_delete(self, policy_id, params):
        if not self._check_token() or not self._require_policy():
            return None
        policy = self.policy_store.get_policy(policy_id)
        if not policy:
            return self._send_json(404, {"error": f"政策 {policy_id} 不存在"})
        pdf_name = str(policy.get("pdf") or "")
        delete_pdf = str(params.get("deletePdf") or "").lower() in ("1", "true", "yes")
        if not self.policy_store.delete_policy(policy_id):
            return self._send_json(500, {"error": "删除政策失败"})
        pdf_deleted = False
        if delete_pdf and pdf_name and self.policy_store.pdf_references(pdf_name) == 0:
            pdf_deleted = self.policy_store.delete_pdf(pdf_name)
        return self._send_json(
            200,
            {
                "deleted": True,
                "id": policy_id,
                "pdfDeleted": pdf_deleted,
                "message": "政策已删除" + ("，原文一并删除" if pdf_deleted else "，原文保留"),
            },
        )

    def _handle_policy_clear_all(self, params):
        """清空政策库全部政策与 PDF；需口令 + confirm=clear 双重确认。"""
        if not self._check_token() or not self._require_policy():
            return None
        if str(params.get("confirm") or "").lower() != "clear":
            return self._send_json(
                400,
                {"error": "危险操作：请带 confirm=clear 参数确认清空（不可恢复）"},
            )
        removed = self.policy_store.clear_all()
        return self._send_json(
            200,
            {
                "cleared": True,
                **removed,
                "message": f"已清空 {removed['policies']} 条政策、{removed['pdfs']} 份原文（不可恢复）",
            },
        )

    def _stream_policy_zip_to_file(self) -> tuple[Path, int, str]:
        """流式接收政策整包 ZIP 直写临时文件并算 SHA256。"""
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise ValueError("上传的 ZIP 文件为空")
        if length > POLICY_MAX_ZIP_UPLOAD_BYTES:
            raise OverflowError(
                f"ZIP 文件过大（{length} 字节，上限 {POLICY_MAX_ZIP_UPLOAD_BYTES} 字节）"
            )
        tmp_fd, tmp_path_str = tempfile.mkstemp(prefix="policy_import_", suffix=".zip")
        tmp_path = Path(tmp_path_str)
        hasher = hashlib.sha256()
        written = 0
        try:
            with os.fdopen(tmp_fd, "wb") as f:
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        break
                    f.write(chunk)
                    hasher.update(chunk)
                    written += len(chunk)
                    remaining -= len(chunk)
            if written != length:
                raise ValueError(f"上传连接中断（已接收 {written}/{length} 字节）")
            return tmp_path, written, hasher.hexdigest()
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

    def _handle_policy_zip_replace(self, params):
        if not self._check_token() or not self._require_policy():
            return None
        zip_name = unquote(params.get("name") or "政策整包.zip")
        try:
            tmp_path, zip_size, zip_sha = self._stream_policy_zip_to_file()
        except OverflowError as exc:
            return self._send_json(413, {"error": str(exc)})
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        try:
            job = self.policy_importer.start_from_file(
                tmp_path,
                zip_name=zip_name,
                zip_size=zip_size,
                zip_sha=zip_sha,
                policy_store=self.policy_store,
            )
            return self._send_json(202, job)
        except RuntimeError as exc:
            tmp_path.unlink(missing_ok=True)
            return self._send_json(409, {"error": str(exc)})
        except ValueError as exc:
            tmp_path.unlink(missing_ok=True)
            return self._send_json(400, {"error": str(exc)})

    def _handle_policy_import_job(self, job_id):
        if not self._require_policy():
            return None
        job = self.policy_importer.get_job(job_id)
        if not job:
            return self._send_json(404, {"error": f"未找到导入任务：{job_id}"})
        return self._send_json(200, job)

    # ---- 财报 SQLite 处理器 -----------------------------------------------

    def _require_finreport(self):
        if self.finreport_store is None:
            self._send_json(503, {"error": "财报数据库服务未初始化"})
            return False
        return True

    def _parse_year_param(self, params, default=2025):
        raw = str(params.get("year") or "").strip()
        if not raw:
            return default
        try:
            yr = int(raw)
            return yr if 2000 <= yr <= 2100 else default
        except ValueError:
            return default

    def _parse_int_param(self, params, key, default):
        raw = str(params.get(key) or "").strip()
        if not raw:
            return default
        try:
            return int(raw)
        except ValueError as exc:
            raise ValueError(f"参数 {key} 必须为整数") from exc

    def _handle_finreport_chains(self, params):
        if not self._require_finreport():
            return None
        year = self._parse_year_param(params, 2025)
        return self._send_json(200, self.finreport_store.read_chains_meta(year=year))

    def _handle_finreport_companies(self, params):
        if not self._require_finreport():
            return None
        try:
            year = self._parse_year_param(params, 2025)
            ids_raw = str(params.get("ids") or "").strip()
            ids = [x.strip() for x in ids_raw.split(",") if x.strip()] if ids_raw else None
            page = self._parse_int_param(params, "page", 1)
            page_size = self._parse_int_param(params, "pageSize", 30)
            chain_key = unquote(params.get("chain") or "").strip()
            segment = unquote(params.get("segment") or "").strip()
            sub_segment = unquote(params.get("subSegment") or "").strip()
            include_cross = str(params.get("includeCross") or "").lower() in ("1", "true", "yes")
            query = unquote(params.get("q") or "").strip()
            sort = str(params.get("sort") or "rev25_desc").strip()
            cursor = str(params.get("cursor") or "").strip() or None
            payload = self.finreport_store.query_companies_page(
                chain_key=chain_key,
                segment=segment,
                sub_segment=sub_segment,
                include_cross=include_cross,
                query=query,
                sort=sort,
                page=page,
                page_size=page_size,
                cursor=cursor,
                ids=ids,
                year=year,
            )
            return self._send_json(200, payload)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})

    def _handle_finreport_search(self, params):
        if not self._require_finreport():
            return None
        try:
            year = self._parse_year_param(params, 2025)
            limit = self._parse_int_param(params, "limit", 20)
            query = unquote(params.get("q") or "").strip()
            chain_key = unquote(params.get("chain") or "").strip()
            payload = self.finreport_store.search_companies(
                query=query, chain_key=chain_key, limit=limit, year=year
            )
            return self._send_json(200, payload)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})

    def _handle_finreport_index(self, params):
        if not self._require_finreport():
            return None
        year = self._parse_year_param(params, 2025)
        chain_key = unquote(params.get("chain") or "").strip() or None
        return self._send_json(200, self.finreport_store.read_catalog(year=year, chain_code=chain_key))

    def _handle_finreport_admin_summary(self, params):
        if not self._require_finreport():
            return None
        chain_key = unquote(params.get("chain") or "").strip()
        if not chain_key:
            return self._send_json(400, {"error": "缺少 chain 参数"})
        year = self._parse_year_param(params, 2025)
        return self._send_json(200, self.finreport_store.read_chain_admin_summary(chain_key, year=year))

    def _stream_finreport_zip_to_file(self, chain_key: str) -> tuple[Path, int, str]:
        """流式接收财报 ZIP 请求体直写临时文件并同步算 SHA256，避免几百 MB 常驻内存。"""
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise ValueError("上传的 ZIP 文件为空")
        if length > MAX_ZIP_UPLOAD_BYTES:
            raise OverflowError(
                f"ZIP 文件过大（{length} 字节，上限 {MAX_ZIP_UPLOAD_BYTES} 字节）"
            )
        tmp_dir = get_upload_tmp_dir(self.finreport_store)
        safe_prefix = f"finreport_{normalize_chain_code(chain_key) or 'chain'}_"
        tmp_fd, tmp_path_str = tempfile.mkstemp(
            prefix=safe_prefix, suffix=".zip", dir=str(tmp_dir)
        )
        tmp_path = Path(tmp_path_str)
        hasher = hashlib.sha256()
        written = 0
        try:
            with os.fdopen(tmp_fd, "wb") as f:
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        break
                    f.write(chunk)
                    hasher.update(chunk)
                    written += len(chunk)
                    remaining -= len(chunk)
            if written != length:
                raise ValueError(f"上传连接中断（已接收 {written}/{length} 字节）")
            return tmp_path, written, hasher.hexdigest()
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

    def _handle_finreport_zip_replace(self, params):
        if not self._check_token() or not self._require_finreport():
            return None
        chain_key = unquote(params.get("chain") or "").strip()
        if not chain_key:
            return self._send_json(400, {"error": "缺少 chain 参数"})
        zip_name = unquote(params.get("name") or "财报批量替换.zip")
        try:
            tmp_path, zip_size, zip_sha = self._stream_finreport_zip_to_file(chain_key)
        except OverflowError as exc:
            return self._send_json(413, {"error": str(exc)})
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        atlas_db_path = getattr(self.store, "_path", None) if self.store is not None else None
        try:
            job = self.finreport_importer.start_zip_replace_from_file(
                chain_key,
                tmp_path,
                zip_name=zip_name,
                zip_size=zip_size,
                zip_sha=zip_sha,
                finreport_store=self.finreport_store,
                atlas_db_path=atlas_db_path,
                atlas_store=self.store,
            )
            return self._send_json(202, job)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except RuntimeError as exc:
            return self._send_json(409, {"error": str(exc)})

    def _handle_finreport_import_job(self, job_id):
        job = self.finreport_importer.get_job(job_id)
        if not job:
            return self._send_json(404, {"error": f"未找到导入任务：{job_id}"})
        return self._send_json(200, job)

    def _handle_finreport_clear_chain(self, params):
        if not self._check_token() or not self._require_finreport():
            return None
        chain_key = unquote(params.get("chain") or "").strip()
        if not chain_key:
            return self._send_json(400, {"error": "缺少 chain 参数"})
        try:
            res = self.finreport_store.clear_chain_finreports(chain_key)
            return self._send_json(200, res)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})

    def _handle_finreport_statement_averages(self, params, *, is_post: bool):
        if not self._require_finreport():
            return None
        year = self._parse_year_param(params, 2025)
        chain_key = unquote(params.get("chain") or "").strip()
        codes: list[str] | None = None
        if is_post:
            raw = self._read_body()
            if raw:
                try:
                    payload = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    return self._send_json(400, {"error": f"JSON 解析失败：{exc}"})
                if isinstance(payload, dict):
                    if payload.get("year") is not None:
                        try:
                            y = int(payload["year"])
                            if 2000 <= y <= 2100:
                                year = y
                        except (TypeError, ValueError):
                            pass
                    if payload.get("chain"):
                        chain_key = str(payload["chain"]).strip()
                    if isinstance(payload.get("codes"), list):
                        codes = [str(x).strip() for x in payload["codes"] if str(x).strip()]
        else:
            codes_raw = str(params.get("codes") or "").strip()
            if codes_raw:
                codes = [x.strip() for x in codes_raw.split(",") if x.strip()]
        result = self.finreport_store.read_statement_averages(
            codes=codes, chain_key=chain_key, year=year
        )
        return self._send_json(200, result)

    def _handle_finreport_overview(self, chain_key, params):
        if not self._require_finreport():
            return None
        year = self._parse_year_param(params, 2025)
        agg = str(params.get("agg") or "avg").strip().lower()
        segment = unquote(params.get("segment") or "").strip()
        sub_segment = unquote(params.get("subSegment") or "").strip()
        include_cross = str(params.get("includeCross") or "").lower() in ("1", "true", "yes")
        overview = self.finreport_store.read_overview(
            chain_key,
            agg=agg,
            segment=segment,
            sub_segment=sub_segment,
            include_cross=include_cross,
            year=year,
        )
        if not overview:
            return self._send_json(404, {"error": f"未找到产业链 {chain_key}"})
        return self._send_json(200, overview)

    def _handle_finreport_company(self, code, params):
        if not self._require_finreport():
            return None
        year = self._parse_year_param(params, 2025)
        detail = self.finreport_store.read_company_detail(code, year=year)
        if not detail:
            return self._send_json(404, {"error": f"未找到企业财报：{code}"})
        return self._send_json(200, detail)

    def _handle_finreport_checks(self, code, params):
        if not self._require_finreport():
            return None
        try:
            period = str(params.get("period") or "").strip() or None
            status = str(params.get("status") or "").strip() or None
            scope = str(params.get("scope") or "").strip() or None
            page = self._parse_int_param(params, "page", 1)
            page_size = self._parse_int_param(params, "pageSize", 50)
            report = self.finreport_store.read_reconciliation(
                code,
                period_code=period,
                status=status,
                scope=scope,
                page=page,
                page_size=page_size,
            )
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        if not report:
            return self._send_json(404, {"error": f"未找到企业勾稽记录：{code}"})
        return self._send_json(200, report)

    def _handle_finreport_upload(self, params):
        if not self._check_token() or not self._require_finreport():
            return None
        body = self._read_body()
        if not body:
            return self._send_json(400, {"error": "请求体为空，请上传五页基础分析表 Excel"})
        try:
            from finreport_parser import parse_basic_workbook
        except Exception as exc:  # noqa: BLE001
            return self._send_json(500, {"error": f"解析器加载失败：{exc}"})
        try:
            parsed = parse_basic_workbook(body)
        except Exception as exc:  # noqa: BLE001
            return self._send_json(400, {"error": f"Excel 解析失败：{exc}"})

        file_name = unquote(params.get("name") or "基础分析表.xlsx")
        stock_code = unquote(params.get("stockCode") or "").strip().split(".")[0] or parsed.get("stockCode") or ""
        if not stock_code:
            m = re.search(r"(\d{6})", file_name)
            stock_code = m.group(1) if m else ""
        stock_symbol = parsed.get("stockSymbol") or None
        credit_code = unquote(params.get("creditCode") or "").strip() or None
        full_name = unquote(params.get("fullName") or "").strip() or parsed.get("companyTitle") or file_name
        short_name = unquote(params.get("shortName") or "").strip() or full_name
        chain_param = unquote(params.get("chain") or "").strip()
        chain_code = normalize_chain_code(chain_param or "ic")
        segment = unquote(params.get("segment") or "").strip()
        sub_segment = unquote(params.get("subSegment") or "").strip()
        tier = unquote(params.get("tier") or "上市企业").strip()
        region = unquote(params.get("region") or "").strip()
        store_blob = str(params.get("storeBlob") or "0").lower() in ("1", "true", "yes")

        # 与产业链主页同源：自动匹配主页一级/二级环节与跨链归属（若未手工指定环节）
        memberships: list[dict] = []
        atlas_db_path = getattr(self.store, "_path", None) if self.store is not None else None
        try:
            from finreport_atlas_sync import (
                load_homepage_chain_catalogs,
                resolve_company_homepage_memberships,
                sync_homepage_skeleton_to_store,
            )

            if not self.finreport_store.stats()["chains"]:
                catalogs = sync_homepage_skeleton_to_store(
                    self.finreport_store, atlas_db_path=atlas_db_path
                )
            elif not segment:
                catalogs = load_homepage_chain_catalogs(atlas_db_path=atlas_db_path)
            else:
                catalogs = {}

            if not segment and catalogs:
                resolved = resolve_company_homepage_memberships(
                    catalogs,
                    stock_code=stock_code,
                    credit_code=credit_code or "",
                    full_name=full_name,
                    short_name=short_name,
                    preferred_chain=chain_param,
                )
                if resolved["matched"]:
                    memberships = resolved["memberships"]
                    meta_hp = resolved["meta"]
                    credit_code = credit_code or meta_hp.get("credit_code") or None
                    region = region or meta_hp.get("region") or ""
                    full_name = full_name or meta_hp.get("full_name") or full_name
        except Exception:  # noqa: BLE001
            memberships = []

        if not memberships:
            if not any(ch["code"] == chain_code for ch in self.finreport_store.stats()["chains"]):
                self.finreport_store.upsert_chain(
                    chain_code,
                    name=f"{chain_code}产业链",
                    short_name=chain_code,
                    status="active",
                )
            memberships = [
                {
                    "chain_code": chain_code,
                    "is_primary": True,
                    "level1_segment": segment,
                    "level2_segment": sub_segment,
                    "tier": tier,
                    "source_list": file_name,
                }
            ]

        res = self.finreport_store.save_parsed_workbook(
            parsed,
            company_meta={
                "short_name": short_name,
                "full_name": full_name,
                "credit_code": credit_code,
                "stock_code": stock_code or None,
                "stock_symbol": stock_symbol,
                "is_listed": bool(stock_code),
                "region": region,
            },
            chain_memberships=memberships,
            file_name=file_name,
            raw_bytes=body,
            store_blob=store_blob,
            operator="http_upload",
            replace_memberships=bool(not segment and memberships),
        )
        return self._send_json(
            200,
            {
                "saved": True,
                "companyId": res["companyId"],
                "stockCode": stock_code,
                "templateVer": parsed.get("templateVer") or "basic_20261201",
                "batchId": res["batchId"],
                "periods": sorted({p for p, _ in parsed.get("bs", {}).keys()}),
                "checksPassed": res["checksPassed"],
                "checksTotal": res["checksTotal"],
                "message": "五页基础分析表已解析落库并完成勾稽校验",
            },
        )


def _runtime_banner() -> str:
    """打印运行时版本与 SQLite 兼容性结论，便于在旧环境部署时快速定位问题。"""
    import sqlite3

    ver = sqlite3.sqlite_version_info
    notes: list[str] = []
    if ver < (3, 24, 0):
        notes.append("⚠ SQLite < 3.24：UPSERT 不可用，财报导入会失败，请升级")
    elif ver < (3, 25, 0):
        notes.append("SQLite 3.24：窗口函数不可用，已走 Python 侧排名兼容路径")
    if ver < (3, 27, 0):
        notes.append("SQLite < 3.27：VACUUM INTO 不可用，快照脚本自动降级为 backup API")

    fts = "可用"
    try:
        probe = sqlite3.connect(":memory:")
        probe.execute("CREATE VIRTUAL TABLE _fts_probe USING fts5(x)")
        probe.close()
    except Exception:  # noqa: BLE001 —— 仅探测，失败即代表未编译 FTS5
        fts = "⚠ 不可用（财报企业名搜索会报错，需带 FTS5 的 libsqlite3）"

    lines = [
        f"  python       : {sys.version.split()[0]}",
        f"  sqlite       : {sqlite3.sqlite_version}（FTS5 {fts}）",
    ]
    lines.extend(f"  compat       : {note}" for note in notes)
    return "\n".join(lines)


def serve():
    store = AtlasStore(DB_PATH)
    fr_store = FinReportStore(FINREPORT_DB_PATH)
    cleanup_stale_temp_zips(fr_store)
    policy_store = PolicyStore(POLICY_DB_PATH)
    AtlasServiceHandler.store = store
    AtlasServiceHandler.finreport_store = fr_store
    AtlasServiceHandler.policy_store = policy_store
    server = ThreadingHTTPServer((HOST, PORT), AtlasServiceHandler)
    server.daemon_threads = True
    print(
        f"atlas-data 服务已启动：http://{HOST}:{PORT}\n"
        f"  atlas db     : {DB_PATH}\n"
        f"  finreport db : {FINREPORT_DB_PATH}\n"
        f"  policy db    : {POLICY_DB_PATH}\n"
        f"{_runtime_banner()}"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        fr_store.close()
        policy_store.close()
        store.close()


if __name__ == "__main__":
    serve()
