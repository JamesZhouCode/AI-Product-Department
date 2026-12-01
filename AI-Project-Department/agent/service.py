"""产业链图谱 · 管理员上传数据服务（标准库 HTTP + SQLite，零第三方依赖）。

路由：
  GET    /api/health                      库状态 + 各产业组统计（兼容链知智答探测）
  PUT    /api/atlas/file?industry=&name=&kind=   上传 Excel 原件（raw body），同名覆盖
  POST   /api/atlas/file/<id>/data        写入解析结果 {"data": {...}, "details": {...}}
  GET    /api/atlas/data?industry=        合并后的数据源（后上传者覆盖先上传者）
  GET    /api/atlas/files?industry=       文件清单
  GET    /api/atlas/file/<id>/content     下载 Excel 原件
  DELETE /api/atlas/file/<id>             删除单个文件（其企业/关系/详情同时消失）
  DELETE /api/atlas/group?industry=       清空某产业组全部上传数据（恢复默认数据源）

启动：python agent/service.py（默认 127.0.0.1:8787）
"""

from __future__ import annotations

import gzip
import json
import os
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from atlas_store import AtlasStore, normalize_group, utc_now  # noqa: E402

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = os.environ.get("ATLAS_DB") or str(BASE_DIR / "data" / "atlas.db")
HOST = os.environ.get("AGENT_HOST") or "127.0.0.1"
PORT = int(os.environ.get("AGENT_PORT") or "8787")
MAX_BODY = 512 * 1024 * 1024
# 设置后上传/删除需带 X-Atlas-Token；默认内网演示不校验。
TOKEN = os.environ.get("ATLAS_TOKEN") or ""

# /api/health 返回的产业组标签（code 即 industryGroupFor 的六个组 id）。
INDUSTRY_LABELS = {
    "integrated-circuit": "集成电路",
    "power": "电力装备（含储能）",
    "storage": "储能产业",
    "biomed": "生物医药",
    "ai": "人工智能",
    "compute": "算力产业",
}

_FILE_ID_RE = re.compile(r"^/api/atlas/file/(\d+)(/data|/content)?$")


class AtlasServiceHandler(BaseHTTPRequestHandler):
    server_version = "AtlasDataService/1.0"
    protocol_version = "HTTP/1.1"
    store: AtlasStore = None  # 由 serve() 注入

    # ---- 基础工具 ---------------------------------------------------------

    def log_message(self, fmt, *args):  # 精简日志：时间 + 请求行
        sys.stdout.write("[%s] %s\n" % (utc_now(), fmt % args))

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
            if path == "/api/atlas/data":
                return self._handle_data(params)
            if path == "/api/atlas/files":
                return self._handle_files(params)
            match = _FILE_ID_RE.match(path)
            if match and match.group(2) == "/content":
                return self._handle_file_content(int(match.group(1)))
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001 —— 统一兜底返回 JSON 错误
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def do_PUT(self):
        path, params = self._query()
        try:
            if path == "/api/atlas/file":
                return self._handle_upload(params)
            return self._send_json(404, {"error": f"未知路径 {path}"})
        except Exception as failure:  # noqa: BLE001
            traceback.print_exc()
            return self._send_json(500, {"error": str(failure)})

    def do_POST(self):
        path, _ = self._query()
        try:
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
            if path == "/api/atlas/group":
                return self._handle_delete_group(params)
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
        return self._send_json(
            200,
            {
                "status": "ok",
                "service": "atlas-data",
                "generatedAt": utc_now(),
                "industries": industries,
                "atlas": {"files": sum(i["fileCount"] for i in industries), "companies": total},
            },
        )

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
        if not group or not self.store.delete_file(file_id):
            return self._send_json(404, {"error": f"文件 {file_id} 不存在"})
        merged = self.store.read_merged(group)
        files = (merged or {}).get("files") or []
        companies = ((merged or {}).get("data") or {}).get("companies") or []
        return self._send_json(
            200,
            {
                "deleted": True,
                "fileId": file_id,
                "industryId": group,
                "remainingFiles": len(files),
                "companyCount": len(companies),
                "cleared": bool((merged or {}).get("cleared")),
            },
        )

    def _handle_delete_group(self, params):
        if not self._check_token():
            return None
        industry = params.get("industry") or ""
        if not industry:
            return self._send_json(400, {"error": "缺少 industry 参数"})
        deleted = self.store.delete_group(industry)
        return self._send_json(200, {"deleted": deleted, "industryId": normalize_group(industry)})


def serve():
    store = AtlasStore(DB_PATH)
    AtlasServiceHandler.store = store
    server = ThreadingHTTPServer((HOST, PORT), AtlasServiceHandler)
    server.daemon_threads = True
    print(f"atlas-data 服务已启动：http://{HOST}:{PORT}  (db: {DB_PATH})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        store.close()


if __name__ == "__main__":
    serve()
