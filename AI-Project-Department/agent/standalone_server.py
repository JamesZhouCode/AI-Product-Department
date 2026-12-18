"""政策库 · 自包含单端口服务（前端静态 + API 一体）。

用途：整包部署时，朋友只需在有 Python 3 的机器上跑一条命令，
      浏览器访问单一端口即可看到政策库页面并使用管理面板。

复用 agent/service.py 的 AtlasServiceHandler 处理所有 /api/*，
额外把 frontend/dist 作为静态站点托管，未知路径回退 index.html（SPA）。

启动：
  python agent/standalone_server.py
  环境变量：
    POLICY_PORT   端口，默认 8080
    POLICY_HOST   绑定地址，默认 0.0.0.0（公网必须）
    ATLAS_TOKEN   管理口令；不设则不校验（演示用，生产务必设置）
    POLICY_DB     policy.db 路径，默认 agent/data/policy.db
    WEB_ROOT      前端 dist 目录，默认 frontend/dist
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
sys.path.insert(0, str(BASE_DIR))

from service import (  # noqa: E402
    AtlasHTTPServer,
    AtlasServiceHandler,
    AtlasStore,
    DB_PATH,
    POLICY_DB_PATH,
    PolicyStore,
    StaticSite,
    TOKEN,
)

# 财报模块单独依赖 sql/finreport_schema.sql，政策库整包不需要它，
# 缺依赖时自动降级为不带财报，不影响政策库与图谱功能。
FinReportStore = None
try:
    from service import FINREPORT_DB_PATH, FinReportStore  # noqa: E402
except Exception:  # noqa: BLE001
    pass

WEB_ROOT = Path(os.environ.get("WEB_ROOT") or str(PROJECT_ROOT / "frontend" / "dist"))
POLICY_DB = os.environ.get("POLICY_DB") or POLICY_DB_PATH
HOST = os.environ.get("POLICY_HOST") or "0.0.0.0"
PORT = int(os.environ.get("POLICY_PORT") or "8080")
STATIC_SITE = StaticSite(WEB_ROOT) if (WEB_ROOT / "index.html").is_file() else None


class StandaloneHandler(AtlasServiceHandler):
    """在 API 服务基础上托管前端静态站点（复用 StaticSite：gzip/Range/304）。"""

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path.startswith("/api/") or path == "/api":
            return super().do_GET()
        if STATIC_SITE is not None and STATIC_SITE.serve(self, path):
            return None
        return self._send_json(404, {"error": f"前端文件缺失：{path}"})

    def do_HEAD(self):
        path = unquote(urlparse(self.path).path)
        if path.startswith("/api/") or path == "/api":
            return super().do_HEAD()
        if STATIC_SITE is not None and STATIC_SITE.serve(self, path):
            return None
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()


def serve():
    store = AtlasStore(DB_PATH)
    fr_store = None
    if FinReportStore is not None:
        try:
            fr_store = FinReportStore(FINREPORT_DB_PATH)
        except Exception as exc:  # noqa: BLE001 —— 财报非政策库必需，缺依赖就降级
            print(f"财报模块未启用（{exc}），不影响政策库", flush=True)
    policy_store = PolicyStore(POLICY_DB)
    StandaloneHandler.store = store
    StandaloneHandler.finreport_store = fr_store
    StandaloneHandler.policy_store = policy_store
    server = AtlasHTTPServer((HOST, PORT), StandaloneHandler)
    print(
        f"政策库服务已启动：http://{HOST}:{PORT}\n"
        f"  web root   : {WEB_ROOT}\n"
        f"  policy db  : {POLICY_DB}\n"
        f"  token      : {'已设置' if TOKEN else '未设置（任何人可增删，生产请设 ATLAS_TOKEN）'}",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if fr_store is not None:
            fr_store.close()
        policy_store.close()
        store.close()


if __name__ == "__main__":
    serve()
