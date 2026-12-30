"""产业链图谱 · 管理员上传数据服务（标准库 HTTP + SQLite，零第三方依赖）。

路由：
  GET    /api/health                      库状态 + 各产业组统计（兼容链知智答探测）
  PUT    /api/atlas/zip?industry=&name=    上传产业图谱数据包（10 张表的 ZIP），整包替换旧数据
  PUT    /api/atlas/file?industry=&name=&kind=   上传单个文件原件（raw body），同名覆盖
  POST   /api/atlas/file/<id>/data        写入解析结果 {"data": {...}, "details": {...}}
  GET    /api/atlas/data?industry=        合并后的数据源（后上传者覆盖先上传者）
  GET    /api/map/points?industry=        地图首屏精简点位 + 精简关系（轻量，不带动图细节）
  GET    /api/map/details?industry=&bbox=&zoom=  地图放大后按视野查询企业详情与关系
  GET    /api/map/company?industry=&id=&name=    选中单家企业时补全详情与关系
  GET    /api/atlas/files?industry=       文件清单
  GET    /api/atlas/file/<id>/content     下载数据包 / Excel 原件
  DELETE /api/atlas/file/<id>             永久删除单个文件（不回收站，不可恢复）
  DELETE /api/atlas/group?industry=&revert=  清空某产业组全部上传数据（revert=1 回到内置数据）

政策库（独立 policy.db）：
  GET    /api/policies?chain=             政策列表（按赛道），前端政策页数据源
  GET    /api/policies/stats              政策库统计
  GET    /api/policies/focus              重点省市/城市排序配置（整包携带）
  GET    /api/policies/pdf?name=          下载政策原文 PDF（按文件名，同名去重）
  POST   /api/policies                    新增/更新一条政策（JSON，需 token）
  POST   /api/policies/batch              批量导入政策（JSON 数组，需 token）
  PUT    /api/policies/pdf?name=          上传政策 PDF（raw body，需 token）
  DELETE /api/policies/<id>?deletePdf=1   删除一条政策（默认保留 PDF，需 token）

行业研究报告（独立 report.db）：
  GET    /api/reports?industry=           已导入的报告清单（按产业分组）
  GET    /api/reports/latest?industry=    最新一份报告（含解析后的结构化正文）
  GET    /api/reports/<id>/pdf            下载/预览报告原件 PDF
  POST   /api/reports?industry=           导入一份 PDF 报告（JSON：parsed + pdfBase64，需 token）
  DELETE /api/reports/<id>                删除一份报告（行研报告页对应内容一并移除，需 token）

启动：python agent/service.py（默认 127.0.0.1:8787）
"""

from __future__ import annotations

import base64
import binascii
from collections import OrderedDict
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import traceback
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from atlas_store import (  # noqa: E402
    AtlasStore,
    HEAVY_MEMORY_LOCK,
    build_offchain_rows,
    normalize_group,
    payload_summary_from_dict,
    utc_now,
)
from atlas_zip_parser import parse_atlas_zip, payload_summary  # noqa: E402
from map_store import MapStore, get_map_store, warm_map_index  # noqa: E402
from compat import safe_unlink  # noqa: E402
from finreport_review import ReviewConflict, ReviewRequired  # noqa: E402
from finreport_store import FinReportStore, normalize_chain_code, security_code, zip_company_name, zip_stock_code  # noqa: E402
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
from report_store import ReportStore  # noqa: E402
from upload_history import (  # noqa: E402
    KIND_ATLAS,
    KIND_FINREPORT,
    KIND_POLICY,
    KIND_REPORT,
    UploadHistoryStore,
)

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = os.environ.get("ATLAS_DB") or str(BASE_DIR / "data" / "atlas.db")
MAP_DB_PATH = os.environ.get("MAP_DB") or str(Path(DB_PATH).with_name("map.db"))
FINREPORT_DB_PATH = os.environ.get("FINREPORT_DB") or str(BASE_DIR / "data" / "finreport.db")
POLICY_DB_PATH = os.environ.get("POLICY_DB") or str(BASE_DIR / "data" / "policy.db")
REPORT_DB_PATH = os.environ.get("REPORT_DB") or str(BASE_DIR / "data" / "report.db")
UPLOAD_HISTORY_DB_PATH = (
    os.environ.get("UPLOAD_HISTORY_DB") or str(Path(DB_PATH).with_name("upload_history.db"))
)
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
_FINREPORT_COMP_RE = re.compile(r"^/api/finreport/companies/([^/]+)(/checks)?$")
_FINREPORT_CHAIN_RE = re.compile(r"^/api/finreport/chains/([^/]+)/overview$")
_FINREPORT_JOB_RE = re.compile(r"^/api/finreport/import/jobs/([A-Za-z0-9_-]+)$")
_POLICY_ID_RE = re.compile(r"^/api/policies/([^/]+)$")
_POLICY_JOB_RE = re.compile(r"^/api/policies/import/jobs/([A-Za-z0-9_-]+)$")
_REPORT_ID_RE = re.compile(r"^/api/reports/([A-Za-z0-9_-]+)(/pdf)?$")
# 上传报告解析结果体量上限（正文字符串 JSON）与原件上限
MAX_REPORT_PARSED_BYTES = 32 * 1024 * 1024
MAX_REPORT_PDF_BYTES = 100 * 1024 * 1024

# /api/atlas/data 的响应字节缓存：合并数据对象不再常驻内存（储能单个 trim 包
# 反序列化后可达数百 MB，多人并发时每个产业组各留一份会挤爆 2GB 内存）。
# 这里只缓存「gzip 压缩后的序列化字节」（储能约 5 MB）：命中后直接回写，
# 再次进入页面只剩一次 304 协商。键为 (产业组, trim, ETag)；写入/删除后由
# store 的 invalidator 回调清理。
_DATA_BODY_CACHE: "OrderedDict[tuple, dict]" = OrderedDict()
_DATA_BODY_CACHE_LOCK = threading.Lock()
_DATA_BODY_CACHE_BYTES = 0
_DATA_BODY_CACHE_MAX_BYTES = int(os.environ.get("ATLAS_DATA_CACHE_MB") or "64") * 1024 * 1024
# 重型任务串行锁（与 atlas_store 共享）：数据包冷构建（反序列化上百 MB +
# 合并 + 压缩）、链外索引补建、上传解析落库共用，避免并发内存峰值叠加把
# 2GB 机器 OOM。命中字节缓存的普通数据请求不拿这把锁，不受影响。
_HEAVY_WORK_LOCK = HEAVY_MEMORY_LOCK
# 进程启动标识：重启后 ETag 一定变化，浏览器不会拿旧副本跟我们协商 304。
_PROCESS_EPOCH = os.urandom(4).hex()


def data_etag(merged: dict, revision: int = 0) -> str:
    """按「文件指纹 + 数据修订号 + 进程标识」生成 ETag。

    文件被上传覆盖 / 删除 / 回填（revision 递增）都会变；重启服务也会变。
    """
    files = merged.get("files") or []
    signature = [
        [item.get("id"), item.get("uploadedAt"), item.get("size")] for item in files
    ]
    signature.append(
        [
            merged.get("version"),
            merged.get("uploadedAt"),
            bool(merged.get("cleared")),
            revision,
            _PROCESS_EPOCH,
        ]
    )
    digest = hashlib.md5(
        json.dumps(signature, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()
    return '"%s"' % digest[:32]


def _data_body_get(key):
    with _DATA_BODY_CACHE_LOCK:
        entry = _DATA_BODY_CACHE.get(key)
        if entry is not None:
            _DATA_BODY_CACHE.move_to_end(key)
        return entry


def _data_body_put(key, gz: bytes, raw_len: int) -> None:
    global _DATA_BODY_CACHE_BYTES
    with _DATA_BODY_CACHE_LOCK:
        old = _DATA_BODY_CACHE.pop(key, None)
        if old is not None:
            _DATA_BODY_CACHE_BYTES -= len(old["gz"])
        _DATA_BODY_CACHE[key] = {"gz": gz, "raw_len": raw_len}
        _DATA_BODY_CACHE_BYTES += len(gz)
        # 超出预算时按 LRU 淘汰旧条目；至少保留最新一条（单组数据仍可服务）。
        while len(_DATA_BODY_CACHE) > 1 and _DATA_BODY_CACHE_BYTES > _DATA_BODY_CACHE_MAX_BYTES:
            _, evicted = _DATA_BODY_CACHE.popitem(last=False)
            _DATA_BODY_CACHE_BYTES -= len(evicted["gz"])


def clear_atlas_data_cache(group=None) -> None:
    """写操作后清理已序列化字节缓存；group 为空表示全部清理。"""
    global _DATA_BODY_CACHE_BYTES
    normalized = normalize_group(group) if group else None
    with _DATA_BODY_CACHE_LOCK:
        if normalized is None:
            _DATA_BODY_CACHE.clear()
            _DATA_BODY_CACHE_BYTES = 0
            return
        for key in [item for item in _DATA_BODY_CACHE if item[0] == normalized]:
            evicted = _DATA_BODY_CACHE.pop(key)
            _DATA_BODY_CACHE_BYTES -= len(evicted["gz"])


# JSON 响应字节缓存（序列化 + gzip 结果）：/api/finreport/index 这类响应原始 JSON
# 可达数百 KB，每个请求都重新 json.dumps + gzip 在 2 核机器上是可观的 CPU 开销。
# 只缓存调用方显式传入 cache_key 的产物，key 里带数据版本号，写操作后自动失效。
_JSON_BODY_CACHE: "OrderedDict[tuple, tuple[bytes, bool]]" = OrderedDict()
_JSON_BODY_CACHE_LOCK = threading.Lock()
_JSON_BODY_CACHE_BYTES = 0
_JSON_BODY_CACHE_MAX_BYTES = int(os.environ.get("ATLAS_JSON_CACHE_MB") or "24") * 1024 * 1024
_JSON_BODY_CACHE_MAX_ENTRIES = 64


def _json_body_get(key):
    with _JSON_BODY_CACHE_LOCK:
        entry = _JSON_BODY_CACHE.get(key)
        if entry is not None:
            _JSON_BODY_CACHE.move_to_end(key)
        return entry


def _json_body_put(key, body: bytes, compressed: bool) -> None:
    global _JSON_BODY_CACHE_BYTES
    with _JSON_BODY_CACHE_LOCK:
        old = _JSON_BODY_CACHE.pop(key, None)
        if old is not None:
            _JSON_BODY_CACHE_BYTES -= len(old[0])
        _JSON_BODY_CACHE[key] = (body, compressed)
        _JSON_BODY_CACHE_BYTES += len(body)
        while len(_JSON_BODY_CACHE) > 1 and (
            len(_JSON_BODY_CACHE) > _JSON_BODY_CACHE_MAX_ENTRIES
            or _JSON_BODY_CACHE_BYTES > _JSON_BODY_CACHE_MAX_BYTES
        ):
            _, evicted = _JSON_BODY_CACHE.popitem(last=False)
            _JSON_BODY_CACHE_BYTES -= len(evicted[0])


# 冷构建子进程脚本：把「读 payload + 合并 + json.dumps + gzip」放到独立进程，
# 主进程在这几秒里不占 GIL，其它用户的静态资源 / health / 已缓存数据照常响应。
_ATLAS_BUILDER_SCRIPT = Path(__file__).resolve().with_name("atlas_cache_builder.py")
_SUBPROCESS_BUILD_BROKEN = False
_BUILD_TIMEOUT_SECONDS = 300


def _build_in_subprocess(store, group, trim):
    """在子进程里构建某产业组的数据体；无数据返回 None，失败抛异常。"""
    db_path = str(getattr(store, "_path", "") or "")
    if not db_path or not Path(db_path).is_file() or not _ATLAS_BUILDER_SCRIPT.is_file():
        raise RuntimeError("缺少数据库路径或子进程构建脚本")
    completed = subprocess.run(
        [sys.executable, str(_ATLAS_BUILDER_SCRIPT), db_path, group, "1" if trim else "0"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=_BUILD_TIMEOUT_SECONDS,
    )
    if completed.returncode != 0:
        detail = completed.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(detail[-400:] or f"子进程退出码 {completed.returncode}")
    raw = completed.stdout
    split = raw.find(b"\n")
    if split <= 0:
        raise RuntimeError("子进程输出格式异常")
    try:
        raw_len = int(raw[:split].decode("ascii"))
    except ValueError as failure:
        raise RuntimeError("子进程输出格式异常") from failure
    if raw_len <= 0:
        return None
    return {"gz": raw[split + 1 :], "raw_len": raw_len}


def _build_atlas_body(store, group, trim):
    """构建某份合并数据的 gzip 字节：{"gz", "raw_len"}，无数据返回 None。

    优先在独立子进程做（不阻塞主进程里的其它请求）；子进程不可用时退回进程内构建。
    """
    global _SUBPROCESS_BUILD_BROKEN
    if not _SUBPROCESS_BUILD_BROKEN:
        try:
            return _build_in_subprocess(store, group, trim)
        except Exception as failure:  # noqa: BLE001 —— 退回进程内构建，保证功能可用
            _SUBPROCESS_BUILD_BROKEN = True
            print(f"[atlas] 子进程构建失败，回退进程内构建：{failure}", flush=True)
    merged = store.read_merged(group, trim=trim)
    if not merged:
        return None
    raw = json.dumps(merged, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    del merged
    gz = gzip.compress(raw, 6)
    raw_len = len(raw)
    del raw
    return {"gz": gz, "raw_len": raw_len}


def get_atlas_data_body(store, group, trim, etag):
    """取（或单飞构建）某份合并数据的 gzip 字节：{"gz", "raw_len"}。

    构建期间全局只允许一个线程（_HEAVY_WORK_LOCK）：并发冷请求会排队等待，
    而不是各自把上百 MB 的 payload 解析一遍。真正的解析/压缩在子进程里做，
    等待期间主进程释放 GIL，其它用户的普通请求不受影响。
    """
    key = (group, trim, etag)
    entry = _data_body_get(key)
    if entry is not None:
        return entry
    with _HEAVY_WORK_LOCK:
        entry = _data_body_get(key)
        if entry is not None:
            return entry
        built = _build_atlas_body(store, group, trim)
        if built is None:
            return None
        _data_body_put(key, built["gz"], built["raw_len"])
        return {"gz": built["gz"], "raw_len": built["raw_len"]}


def warm_atlas_data_cache(store):
    """启动后台预热：把各产业 trim 包先压成 gzip 字节缓存，首个用户不用等数秒。

    预热失败不影响服务（用户请求会走原来的即时计算路径）。
    """
    for group in ("storage", "compute", "integrated-circuit"):
        try:
            meta = store.group_meta(group)
            if not meta:
                continue
            etag = data_etag(meta, getattr(store, "revision", 0))
            get_atlas_data_body(store, group, True, etag)
        except Exception:  # noqa: BLE001 —— 预热是尽力而为
            continue


class AtlasHTTPServer(ThreadingHTTPServer):
    """带连接上限与更大监听队列的多线程 HTTP 服务器。

    - request_queue_size 默认只有 5，几十人同时打开页面会被内核排队/丢连接；
    - 每个连接一个线程（HTTP/1.1 keep-alive），空连接靠 handler.timeout 回收；
    - 连接数超过上限时直接回 503，避免线程与内存被打满。
    """

    daemon_threads = True
    request_queue_size = 128

    def __init__(self, server_address, RequestHandlerClass, max_connections=None):
        raw = max_connections or os.environ.get("ATLAS_MAX_CONNECTIONS") or 512
        self.max_connections = max(16, int(raw))
        self._connection_slots = threading.BoundedSemaphore(self.max_connections)
        super().__init__(server_address, RequestHandlerClass)

    def process_request(self, request, client_address):
        if not self._connection_slots.acquire(blocking=False):
            try:
                request.sendall(
                    b"HTTP/1.1 503 Service Unavailable\r\n"
                    b"Content-Type: text/plain; charset=utf-8\r\n"
                    b"Content-Length: 0\r\nConnection: close\r\n\r\n"
                )
            except OSError:
                pass
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._connection_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._connection_slots.release()


class AtlasServiceHandler(BaseHTTPRequestHandler):
    server_version = "AtlasDataService/1.0"
    protocol_version = "HTTP/1.1"
    # 空闲 keep-alive 连接 60 秒后关闭，释放线程；同时作为大响应写超时上限。
    timeout = 60
    disable_nagle_algorithm = True
    store: AtlasStore = None  # 由 serve() 注入
    map_store: MapStore | None = None  # 地图点位 / 详情索引（未注入时按需懒创建）
    finreport_store: FinReportStore | None = None  # 由 serve() 注入
    finreport_importer: FinReportZipImportManager = FinReportZipImportManager()
    policy_store: PolicyStore | None = None  # 由 serve() 注入
    policy_importer: PolicyZipImportManager = PolicyZipImportManager()
    report_store: ReportStore | None = None  # 由 serve() 注入
    upload_history: UploadHistoryStore | None = None  # 由 serve() 注入

    # ---- 基础工具 ---------------------------------------------------------

    def _record_upload(self, kind: str):
        """登记一次成功上传（类型 + 时间）；记录失败不影响上传结果。"""
        if self.upload_history is None:
            return
        try:
            self.upload_history.record(kind)
        except Exception:  # noqa: BLE001
            traceback.print_exc()

    def end_headers(self):
        # 所有响应（JSON、下载、静态资源、304/404/500、预检）统一允许跨域，
        # 前端与后端分开部署时（如前端静态站点在另一域名/端口）可直接访问。
        if not any(
            b"access-control-allow-origin:" in line.lower()
            for line in (getattr(self, "_headers_buffer", None) or [])
        ):
            self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_OPTIONS(self):
        # 跨域预检：PUT/POST/DELETE 带 JSON 或 X-Atlas-Token 时浏览器先发 OPTIONS。
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, DELETE, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            self.headers.get("Access-Control-Request-Headers")
            or "Content-Type, X-Atlas-Token",
        )
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, fmt, *args):  # 精简日志：时间 + 请求行（避免 stdout 断管拖垮请求）
        try:
            sys.stdout.write("[%s] %s\n" % (utc_now(), fmt % args))
            sys.stdout.flush()
        except OSError:
            pass

    def _send_json(self, status, payload, cache_key=None):
        accepts_gzip = "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
        if cache_key is not None and status == 200 and accepts_gzip:
            entry = _json_body_get(cache_key)
            if entry is None:
                raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                if len(raw) >= 4096:
                    packed = gzip.compress(raw, 6)
                    entry = (packed, True) if len(packed) < len(raw) else (raw, False)
                else:
                    entry = (raw, False)
                _json_body_put(cache_key, entry[0], entry[1])
            body, compressed = entry
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            if compressed:
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        # 合并数据源含数万条关系，未压缩可达上百 MB；浏览器自带解压，
        # 压缩后通常只剩 1/5 ~ 1/10，首屏拉取时间大幅下降。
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
        self.send_header("Cache-Control", "no-store")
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
        # 行业均值必须区分没有指定名册和显式空名册，其他路由沿用原来的空值处理。
        keep_empty = parsed.path == "/api/finreport/statement-averages"
        params = {k: v[-1] for k, v in parse_qs(parsed.query, keep_blank_values=keep_empty).items()}
        return parsed.path, params

    # ---- 路由 -------------------------------------------------------------

    def do_GET(self):
        path, params = self._query()
        try:
            if path == "/api/health":
                return self._handle_health()
            if path == "/api/upload-history":
                return self._handle_upload_history()
            # ---- 政策库（独立 policy.db） ----
            if path == "/api/policies":
                return self._handle_policy_list(params)
            if path == "/api/policies/stats":
                return self._handle_policy_stats()
            if path == "/api/policies/focus":
                return self._handle_policy_focus()
            if path == "/api/policies/pdf":
                return self._handle_policy_pdf_download(params)
            # ---- 行业研究报告（独立 report.db） ----
            if path == "/api/reports":
                return self._handle_report_list(params)
            if path == "/api/reports/latest":
                return self._handle_report_latest(params)
            report_match = _REPORT_ID_RE.match(path)
            if report_match and report_match.group(2) == "/pdf":
                return self._handle_report_pdf(report_match.group(1), params)
            policy_job = _POLICY_JOB_RE.match(path)
            if policy_job:
                return self._handle_policy_import_job(policy_job.group(1))
            if path == "/api/atlas/data":
                return self._handle_data(params)
            if path == "/api/map/points":
                return self._handle_map_points(params)
            if path == "/api/map/details":
                return self._handle_map_details(params)
            if path == "/api/map/company":
                return self._handle_map_company(params)
            if path == "/api/atlas/files":
                return self._handle_files(params)
            if path == "/api/atlas/offchain-relations":
                return self._handle_offchain_relations(params)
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
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            # 客户端在响应写到一半时断开（关页面 / 切页 / 请求超时取消）。
            # 这是正常的中断，不是服务端故障：直接收尾，别再往已断的 socket 写 500。
            return None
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
            if path == "/api/atlas/zip":
                return self._handle_zip_replace(params)
            if path == "/api/policies/pdf":
                return self._handle_policy_pdf_upload(params)
            if path == "/api/finreport/workbook":
                try:
                    return self._handle_finreport_upload(params)
                except ReviewRequired as exc:
                    return self._send_json(409, {"saved": False, "error": str(exc), "review": exc.review})
                except ReviewConflict as exc:
                    return self._send_json(409, {"saved": False, "error": str(exc)})
                except ValueError as exc:
                    return self._send_json(400, {"saved": False, "error": str(exc)})
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def do_POST(self):
        path, params = self._query()
        try:
            if path in ("/api/finreport/import/review", "/api/finreport/admin/restore"):
                return self._handle_finreport_decision(path)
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
            if path == "/api/reports":
                return self._handle_report_upload(params)
            match = _FILE_ID_RE.match(path)
            if match and match.group(2) == "/data":
                return self._handle_payload(int(match.group(1)))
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
            report_match = _REPORT_ID_RE.match(path)
            if report_match and not report_match.group(2):
                return self._handle_report_delete(report_match.group(1))
            if path == "/api/atlas/group":
                return self._handle_delete_group(params)
            if path == "/api/finreport/admin/chain":
                return self._handle_finreport_clear_chain(params)
            match = _FILE_ID_RE.match(path)
            if match and not match.group(2):
                return self._handle_delete(int(match.group(1)))
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def _handle_upload_history(self):
        """管理员上传时间记录（类型 + 时间两列，最新在前）。"""
        items = self.upload_history.list_all() if self.upload_history is not None else []
        return self._send_json(200, {"items": items})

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
        if self.report_store is not None:
            payload["reports"] = self.report_store.stats()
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
        # 解析结果可达上百 MB（储能 155 MB）：前端支持的浏览器会 gzip 压缩后上传
        # （Content-Encoding: gzip），这里按 gzip 魔数透明解压，未压缩的旧请求照常处理。
        if body[:2] == b"\x1f\x8b":
            try:
                body = gzip.decompress(body)
            except OSError as failure:
                return self._send_json(400, {"error": f"payload gzip 解压失败：{failure}"})
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as failure:
            return self._send_json(400, {"error": f"payload 不是合法 JSON：{failure}"})
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
            return self._send_json(400, {"error": "payload 需包含 data 对象"})
        if not self.store.write_payload(file_id, payload):
            return self._send_json(404, {"error": f"文件 {file_id} 不存在，请先上传原件"})
        group = self.store.file_group(file_id)
        return self._send_json(
            200,
            {
                "fileId": file_id,
                "saved": True,
                "industryId": group,
                "message": "解析数据已落库（整包覆盖）",
            },
        )

    def _handle_data(self, params):
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        # trim=1：按展示口径裁剪（关系只留链内、详情不随包），首屏专用。
        trim = str(params.get("trim") or "").lower() in ("1", "true", "yes")
        group = normalize_group(industry)
        # 轻量元数据算 ETag：不再为了判断「变没变」把上百 MB 的 payload 加载一遍。
        meta = self.store.group_meta(group)
        if meta is None:
            return self._send_json(
                200, {"version": 3, "industryId": group, "data": None}
            )
        etag = data_etag(meta, getattr(self.store, "revision", 0))
        if (self.headers.get("If-None-Match") or "").strip() == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        entry = get_atlas_data_body(self.store, group, trim, etag)
        if entry is None:
            # 极端竞态：查完元数据后数据恰好被删除/回退，按未上传处理。
            return self._send_json(
                200, {"version": 3, "industryId": group, "data": None}
            )
        accepts_gzip = "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
        compressed = accepts_gzip and entry["raw_len"] >= 4096
        # 缓存只存 gzip 字节；极少数不支持 gzip 的客户端现场解压回原文。
        body = entry["gz"] if compressed else gzip.decompress(entry["gz"])
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        # no-cache：允许浏览器存副本但每次必须回源校验；文件没变就 304，
        # 重进页面不用再传 4 MB。不能用 no-store，否则浏览器不会带 If-None-Match。
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)
        return None

    def _map_store(self) -> MapStore:
        if self.map_store is not None:
            return self.map_store
        # standalone_server.py 等未显式注入时，按 atlas 库路径复用同一个索引实例。
        return get_map_store(self.store, MAP_DB_PATH)

    def _handle_map_points(self, params):
        """地图首屏：全量精简点位（不含简介 / 股东 / 招投标明细等大字段）。"""
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        group = normalize_group(industry)
        try:
            payload, signature = self._map_store().points(group)
        except Exception as failure:  # noqa: BLE001 —— 索引构建失败返回可读错误
            traceback.print_exc()
            return self._send_json(500, {"error": f"地图点位索引构建失败：{failure}"})
        if payload is None:
            return self._send_json(200, {"version": 3, "industryId": group, "data": None})
        # 缓存键带索引签名：上传 / 删除后签名变化自动生成新条目，不会读到旧点位。
        return self._send_json(200, payload, cache_key=("map-points", group, signature))

    def _handle_map_details(self, params):
        """地图放大后：按视野 bbox 返回视野内企业的完整详情与关系。"""
        industry = params.get("industry") or ""
        raw_bbox = params.get("bbox") or ""
        if not industry or not raw_bbox:
            return self._send_json(400, {"error": "缺少 industry 或 bbox 参数"})
        parts = [part.strip() for part in raw_bbox.split(",")]
        if len(parts) != 4:
            return self._send_json(400, {"error": "bbox 需为 west,south,east,north"})
        try:
            west, south, east, north = (float(part) for part in parts)
        except ValueError:
            return self._send_json(400, {"error": "bbox 坐标不是数字"})
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            return self._send_json(400, {"error": "bbox 范围不合法"})
        raw_zoom = params.get("zoom")
        try:
            zoom = float(raw_zoom) if raw_zoom not in (None, "") else None
        except (TypeError, ValueError):
            zoom = None
        group = normalize_group(industry)
        try:
            result = self._map_store().details(
                group, (west, south, east, north), zoom=zoom
            )
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": f"地图详情索引查询失败：{failure}"})
        if result is None:
            result = {
                "industryId": group,
                "zoom": zoom,
                "bbox": [west, south, east, north],
                "companies": [],
                "relations": [],
                "truncated": False,
                "companyCount": 0,
                "relationCount": 0,
            }
        return self._send_json(200, result)

    def _handle_map_company(self, params):
        """选中单家企业：返回完整详情与关系，地图 / 图谱详情卡不再缺字段。"""
        industry = params.get("industry") or ""
        company_id = params.get("id") or ""
        name = params.get("name") or ""
        if not industry or (not company_id and not name):
            return self._send_json(400, {"error": "缺少 industry 或企业 id / name"})
        group = normalize_group(industry)
        try:
            result = self._map_store().company_detail(group, company_id=company_id, name=name)
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": f"企业详情索引查询失败：{failure}"})
        if result is None:
            result = {"industryId": group, "company": None, "relations": []}
        return self._send_json(200, result)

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
        removed = self.store.delete_file(file_id) if group else None
        if not removed:
            return self._send_json(404, {"error": f"文件 {file_id} 不存在"})
        # 计数直接走轻量元数据，不再为了两个数字把整包 payload 合并解析一遍。
        files = self.store.list_files(group)
        cleared = self.store.cleared_state(group) is not None
        company_count = sum(int(item.get("companyCount") or 0) for item in files)
        return self._send_json(
            200,
            {
                "deleted": True,
                "fileId": file_id,
                "fileName": removed["fileName"],
                "industryId": group,
                "remainingFiles": len(files),
                "companyCount": company_count,
                "cleared": cleared,
                "restorable": False,
                "message": "已永久删除，不可恢复",
            },
        )

    def _handle_delete_group(self, params):
        """清空该产业组的全部上传数据（永久删除）。

        revert=1：连「已清空」标记一起清掉，前台回到系统内置数据；
        默认：保留「已清空」标记，前台显示「没有数据」。
        """
        if not self._check_token():
            return None
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        revert = str(params.get("revert") or "").lower() in ("1", "true", "yes")
        deleted = self.store.delete_group(industry, cleared=not revert)
        return self._send_json(
            200,
            {
                "deleted": deleted,
                "industryId": normalize_group(industry),
                "reverted": revert,
                "restorable": False,
                "message": (
                    f"已删除 {deleted} 个文件，前台恢复系统内置数据"
                    if revert
                    else f"已删除数据包（{deleted} 个文件），该产业链的上传数据已全部清空"
                ),
            },
        )

    def _handle_zip_replace(self, params):
        """上传产业图谱数据包（11 张表的 ZIP），由后端校验表名、解析并整包替换旧数据。

        解析在落库之前完成：表名不对、解析失败都直接返回 400，原数据保持不变。
        浏览器只负责上传压缩包，不再解析 Excel，也不再写 localStorage。
        """
        if not self._check_token():
            return None
        industry = params.get("industry") or ""
        name = unquote(params.get("name") or "")
        kind = unquote(params.get("kind") or "") or "产业图谱数据包"
        tables = params.get("tables") or ""
        if not industry or not name:
            return self._send_json(400, {"error": "缺少 industry 或 name 参数"})
        body = self._read_body()
        if len(body) < 22 or body[:2] != b"PK":
            return self._send_json(400, {"error": "上传内容不是 ZIP 压缩包"})
        try:
            with zipfile.ZipFile(io.BytesIO(body)) as package:
                members = [
                    info.filename
                    for info in package.infolist()
                    if not info.is_dir() and info.filename.lower().endswith((".xlsx", ".xls"))
                ]
        except zipfile.BadZipFile as failure:
            return self._send_json(400, {"error": f"压缩包已损坏：{failure}"})
        if not members:
            return self._send_json(400, {"error": "压缩包里没有任何 Excel 表（.xlsx / .xls）"})
        # 解析与落库都吃内存（储能峰值数百 MB）：与数据包冷构建共用一把串行锁，
        # 避免两个上传或「上传 + 冷构建」同时进行把 2GB 内存打满。
        with _HEAVY_WORK_LOCK:
            try:
                payload = parse_atlas_zip(body, industry)
            except ValueError as failure:
                return self._send_json(400, {"error": f"数据包解析失败：{failure}"})
            except Exception as failure:  # noqa: BLE001 —— 解析异常不暴露堆栈给前端
                traceback.print_exc()
                return self._send_json(500, {"error": f"数据包解析失败：{failure}"})
            # 趁 payload 还在内存里一次算好摘要、链外关系索引和 JSON 字符串，
            # 随后释放 payload 对象，避免落库时多份大对象叠加。
            summary = payload_summary(payload)
            store_summary = payload_summary_from_dict(payload)
            offchain_rows = build_offchain_rows(payload)
            payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            del payload
            replaced = self.store.replace_group(
                industry,
                name,
                kind,
                body,
                payload_json=payload_json,
                summary=store_summary,
                offchain_rows=offchain_rows,
            )
            del payload_json, offchain_rows
            self._record_upload(KIND_ATLAS)
        return self._send_json(
            200,
            {
                "fileId": replaced["fileId"],
                "fileName": name,
                "size": len(body),
                "memberCount": len(members),
                "tables": int(tables) if str(tables).isdigit() else len(members),
                "replacedFiles": replaced["replaced"],
                "summary": summary,
                "message": "数据包已由后端解析并落库，旧数据已整包替换",
            },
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

    def _handle_policy_focus(self):
        """重点省市/城市排序配置。库里没有配置时返回 configured=false，前端用内置默认。"""
        if not self._require_policy():
            return None
        import json as _json
        raw = self.policy_store.get_meta("focus_config", "")
        if not raw:
            return self._send_json(200, {"configured": False, "config": None})
        try:
            config = _json.loads(raw)
        except (ValueError, TypeError):
            return self._send_json(200, {"configured": False, "config": None})
        return self._send_json(200, {"configured": True, "config": config})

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
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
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
            safe_unlink(tmp_path)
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
                on_done=lambda: self._record_upload(KIND_POLICY),
            )
            return self._send_json(202, job)
        except RuntimeError as exc:
            safe_unlink(tmp_path)
            return self._send_json(409, {"error": str(exc)})
        except ValueError as exc:
            safe_unlink(tmp_path)
            return self._send_json(400, {"error": str(exc)})

    def _handle_policy_import_job(self, job_id):
        if not self._require_policy():
            return None
        job = self.policy_importer.get_job(job_id)
        if not job:
            return self._send_json(404, {"error": f"未找到导入任务：{job_id}"})
        return self._send_json(200, job)

    # ---- 行业研究报告处理器 ---------------------------------------------

    def _require_reports(self):
        if self.report_store is None:
            self._send_json(503, {"error": "行业报告数据库服务未初始化"})
            return False
        return True

    def _report_industry(self, params):
        raw = unquote(str(params.get("industry") or "")).strip()
        return normalize_group(raw) if raw else ""

    def _handle_report_list(self, params):
        if not self._require_reports():
            return None
        industry = self._report_industry(params)
        if industry and industry not in INDUSTRY_LABELS:
            return self._send_json(
                400, {"error": "industry 需为 storage / compute / integrated-circuit"}
            )
        reports = self.report_store.list_reports(industry)
        latest = self.report_store.latest_report(industry) if industry else None
        return self._send_json(
            200,
            {
                "reports": reports,
                "total": len(reports),
                "latestId": latest["id"] if latest else "",
            },
        )

    def _handle_report_latest(self, params):
        if not self._require_reports():
            return None
        industry = self._report_industry(params)
        if industry not in INDUSTRY_LABELS:
            return self._send_json(
                400, {"error": "industry 需为 storage / compute / integrated-circuit"}
            )
        record = self.report_store.latest_report(industry)
        return self._send_json(200, {"report": record})

    def _handle_report_pdf(self, report_id, params=None):
        if not self._require_reports():
            return None
        found = self.report_store.get_pdf(report_id)
        if not found:
            return self._send_json(404, {"error": "报告不存在或已被删除"})
        content, file_name = found
        from urllib.parse import quote

        safe_name = re.sub(r'["\\\r\n]', "", file_name or "行业研究报告.pdf")
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        # ?download=1 触发浏览器下载原件（导出报告用），默认 inline 供在线预览。
        disposition = "attachment" if (params or {}).get("download") in ("1", "true", "yes") else "inline"
        self.send_header(
            "Content-Disposition",
            "%s; filename=\"report.pdf\"; filename*=UTF-8''%s" % (disposition, quote(safe_name)),
        )
        self.end_headers()
        self.wfile.write(content)

    def _handle_report_upload(self, params):
        if not self._check_token() or not self._require_reports():
            return None
        industry = self._report_industry(params)
        if industry not in INDUSTRY_LABELS:
            return self._send_json(
                400, {"error": "industry 需为 storage / compute / integrated-circuit"}
            )
        body = self._read_body()
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as failure:
            return self._send_json(400, {"error": f"请求体不是合法 JSON：{failure}"})
        if not isinstance(payload, dict):
            return self._send_json(400, {"error": "请求体需为 JSON 对象"})

        file_name = str(payload.get("fileName") or "").strip().replace("\\", "/")
        file_name = file_name.rsplit("/", 1)[-1]
        if not file_name.lower().endswith(".pdf"):
            return self._send_json(400, {"error": "仅支持导入 .pdf 格式的行业研究报告"})

        parsed = payload.get("parsed")
        if not isinstance(parsed, dict) or not isinstance(parsed.get("parts"), list) or not parsed["parts"]:
            return self._send_json(400, {"error": "报告解析结果为空（未识别到正文章节），无法导入"})
        try:
            parsed_size = len(json.dumps(parsed, ensure_ascii=False).encode("utf-8"))
        except (TypeError, ValueError) as failure:
            return self._send_json(400, {"error": f"报告解析结果无法序列化：{failure}"})
        if parsed_size > MAX_REPORT_PARSED_BYTES:
            return self._send_json(413, {"error": "报告解析结果过大，无法导入"})

        encoded = payload.get("pdfBase64")
        if not isinstance(encoded, str) or not encoded:
            return self._send_json(400, {"error": "缺少报告 PDF 原件（pdfBase64）"})
        try:
            pdf_bytes = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            return self._send_json(400, {"error": "报告 PDF 原件解码失败"})
        if not pdf_bytes.startswith(b"%PDF"):
            return self._send_json(400, {"error": "上传内容不是有效 PDF（缺少 %PDF 文件头）"})
        if len(pdf_bytes) > MAX_REPORT_PDF_BYTES:
            return self._send_json(413, {"error": "报告 PDF 超过 100MB 上限"})

        meta = parsed.get("meta") if isinstance(parsed.get("meta"), dict) else {}
        title = str(meta.get("title") or payload.get("title") or "").strip() or file_name
        raw_pages = meta.get("pages") or payload.get("pageCount") or 0
        try:
            page_count = int(raw_pages)
        except (TypeError, ValueError):
            page_count = 0
        saved = self.report_store.add_report(
            industry=industry,
            file_name=file_name,
            title=title,
            page_count=page_count,
            parsed=parsed,
            pdf_bytes=pdf_bytes,
        )
        self._record_upload(KIND_REPORT)
        return self._send_json(
            200,
            {
                "saved": True,
                "report": saved,
                "message": f"行业报告《{title}》已导入，行研报告页已生效",
            },
        )

    def _handle_report_delete(self, report_id):
        if not self._check_token() or not self._require_reports():
            return None
        if not self.report_store.delete_report(report_id):
            return self._send_json(404, {"error": "报告不存在或已被删除"})
        return self._send_json(
            200,
            {"deleted": True, "id": report_id, "message": "行业报告已删除，页面内容已移除"},
        )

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
        payload = self.finreport_store.read_chains_meta(year=year)
        return self._send_json(
            200,
            payload,
            cache_key=("finreport-chains", self.finreport_store.version, year),
        )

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
            cache_key = None
            if ids is None:
                cache_key = (
                    "finreport-companies",
                    self.finreport_store.version,
                    year,
                    normalize_chain_code(chain_key) if chain_key else "",
                    segment,
                    sub_segment,
                    include_cross,
                    query,
                    sort,
                    page,
                    page_size,
                    cursor or "",
                )
            return self._send_json(200, payload, cache_key=cache_key)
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
        payload = self.finreport_store.read_catalog(year=year, chain_code=chain_key)
        normalized = normalize_chain_code(chain_key) if chain_key else ""
        return self._send_json(
            200,
            payload,
            cache_key=("finreport-catalog", self.finreport_store.version, year, normalized),
        )

    def _handle_finreport_admin_summary(self, params):
        if not self._check_token() or not self._require_finreport():
            return None
        chain_key = normalize_chain_code(unquote(params.get("chain") or "").strip())
        if not chain_key:
            return self._send_json(400, {"error": "缺少 chain 参数"})
        year = self._parse_year_param(params, 2025)
        summary = self.finreport_store.read_chain_admin_summary(chain_key, year=year)
        summary["pendingJobId"] = self.finreport_importer.pending_job_id(chain_key)
        return self._send_json(200, summary)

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
            safe_unlink(tmp_path)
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
                on_done=lambda: self._record_upload(KIND_FINREPORT),
            )
            return self._send_json(202, job)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except RuntimeError as exc:
            return self._send_json(409, {"error": str(exc)})

    def _handle_finreport_decision(self, path):
        if not self._check_token() or not self._require_finreport():
            return None
        try:
            payload = json.loads(self._read_body())
            if not isinstance(payload, dict):
                raise ValueError("请提交复核信息。")
            if path == "/api/finreport/admin/restore":
                batch_id = payload.get("batchId")
                if type(batch_id) is not int or not 0 < batch_id < 2**63 or payload.get("confirm") is not True:
                    raise ValueError("请指定批次并确认恢复。")
                return self._send_json(200, self.finreport_store.restore_report_version(batch_id))
            job = self.finreport_importer.decide_review(
                str(payload.get("jobId") or ""), normalize_chain_code(payload.get("chain") or ""),
                str(payload.get("token") or ""), payload.get("action"),
                payload.get("allowProductRemovals") is True,
                allow_company_removals=payload.get("allowCompanyRemovals") is True,
            )
            return self._send_json(202 if job["status"] == "running" else 200, job)
        except ReviewConflict as exc:
            return self._send_json(409, {"error": str(exc)})
        except (ValueError, TypeError) as exc:
            return self._send_json(400, {"error": str(exc)})

    def _handle_finreport_import_job(self, job_id):
        if not self._check_token():
            return None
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
        try:
            payload = json.loads(self._read_body() or b"{}") if is_post else {}
            if not isinstance(payload, dict):
                raise ValueError("行业均值请求必须为 JSON 对象")
            codes = payload.get("codes")
            ids = payload.get("companyIds")
            if "companyIds" in payload and ids is None:
                raise ValueError("companyIds 必须为正整数数组")
            if "codes" in params:
                if "codes" in payload:
                    raise ValueError("重复指定证券代码")
                codes = [s.strip() for s in params["codes"].split(",") if s.strip()]
            if "companyIds" in params:
                parts = [s.strip() for s in params["companyIds"].split(",") if s.strip()]
                if "companyIds" in payload or any(not re.fullmatch(r"[1-9][0-9]{0,18}", s) for s in parts):
                    raise ValueError("请仅提供一组不含前导零的企业 ID")
                ids = [int(s) for s in parts]
            result = self.finreport_store.read_statement_averages(
                codes=codes, company_ids=ids,
                chain_key=str(payload.get("chain") or params.get("chain") or "").strip(),
                year=self._parse_year_param(payload, self._parse_year_param(params)),
            )
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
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
        file_name = unquote(params.get("name") or "基础分析表.xlsx")
        try:
            parsed = parse_basic_workbook(body, file_name=file_name)
        except Exception as exc:  # noqa: BLE001
            return self._send_json(400, {"error": f"Excel 解析失败：{exc}"})
        if not any(v is not None for sheet in ("bs", "is", "cf") for row in parsed[sheet].values() for v in row.values()):
            return self._send_json(400, {"error": "三张主表没有有效数据，原财报未变动。"})
        requested = str(params.get("stockCode") or "").strip()
        requested_code = security_code(requested)
        if requested and not requested_code:
            raise ValueError("证券代码或交易所不正确，请保留证券代码前导零。")
        parsed_code = parsed["stockCode"]
        if requested_code and parsed_code and zip_stock_code(requested_code) != zip_stock_code(parsed_code):
            raise ValueError("上传指定的企业、文件名或报表证券代码不一致，未写入。")
        stock_code = requested_code or parsed_code
        stock_symbol = parsed["stockSymbol"] or (requested.upper() if "." in requested else None)
        credit_code = unquote(params.get("creditCode") or "").strip() or None
        full_name = unquote(params.get("fullName") or "").strip() or parsed["companyTitle"] or file_name
        if parsed["companyTitle"].endswith("公司") and zip_company_name(full_name) != zip_company_name(parsed["companyTitle"]):
            raise ValueError("上传指定的企业与报表内全称冲突，未写入。")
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
            # 单户更新不允许顺带解除企业在其他链的归属。
            replace_memberships=False,
            review_token=self.headers.get("X-Finreport-Review", ""),
            allow_product_removals=self.headers.get("X-Finreport-Allow-Product-Removals") == "1",
        )
        self._record_upload(KIND_FINREPORT)
        return self._send_json(
            200,
            {
                "saved": True,
                "companyId": res["companyId"],
                "stockCode": stock_code,
                "templateVer": parsed.get("templateVer") or "basic_20261201",
                "batchId": res["batchId"],
                "reviewCounts": res["reviewCounts"],
                "versionCount": res["versionCount"],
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
    # 上传 / 删除后自动清掉对应产业的序列化字节缓存，避免旧数据常驻内存。
    store.add_invalidator(clear_atlas_data_cache)
    fr_store = FinReportStore(FINREPORT_DB_PATH)
    cleanup_stale_temp_zips(fr_store)
    policy_store = PolicyStore(POLICY_DB_PATH)
    report_store = ReportStore(REPORT_DB_PATH)
    upload_history = UploadHistoryStore(UPLOAD_HISTORY_DB_PATH)
    AtlasServiceHandler.store = store
    map_store = get_map_store(store, MAP_DB_PATH)
    AtlasServiceHandler.map_store = map_store
    AtlasServiceHandler.finreport_store = fr_store
    AtlasServiceHandler.policy_store = policy_store
    AtlasServiceHandler.report_store = report_store
    AtlasServiceHandler.upload_history = upload_history
    server = AtlasHTTPServer((HOST, PORT), AtlasServiceHandler)
    # 后台预热 gzip 字节缓存：首个用户打开产业链页面时直接命中（毫秒级），
    # 而不是现算 json.loads + 合并 + 压缩（储能约 8 秒）。
    def _warm_background():
        # 首屏走轻量地图点位接口：先建地图索引，再预热完整数据包的 gzip 缓存。
        warm_map_index(map_store)
        warm_atlas_data_cache(store)

    threading.Thread(target=_warm_background, daemon=True).start()
    print(
        f"atlas-data 服务已启动：http://{HOST}:{PORT}\n"
        f"  atlas db     : {DB_PATH}\n"
        f"  map db       : {MAP_DB_PATH}\n"
        f"  finreport db : {FINREPORT_DB_PATH}\n"
        f"  policy db    : {POLICY_DB_PATH}\n"
        f"  report db    : {REPORT_DB_PATH}\n"
        f"  history db   : {UPLOAD_HISTORY_DB_PATH}\n"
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
        report_store.close()
        upload_history.close()
        store.close()


if __name__ == "__main__":
    serve()
