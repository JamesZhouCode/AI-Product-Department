"""FinReport HTTP 接口端到端单测：验证轻量目录、服务端真分页、游标、FTS5 检索、参数校验与上传落库。"""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import service as service_module
from atlas_store import AtlasStore
from finreport_store import FinReportStore

SAMPLE_688012 = Path(
    "/Users/matthew/projects/财报/集成电路/近年财报分析/"
    "009_中微半导体设备（上海）股份有限公司_688012.SH/"
    "中微半导体设备（上海）股份有限公司_688012_财报分析.xlsx"
)


class FinReportServiceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.atlas_store = AtlasStore(Path(cls.tmp.name) / "atlas.db")
        cls.fr_store = FinReportStore(Path(cls.tmp.name) / "finreport.db")
        cls.fr_store.upsert_chain(
            "ic",
            atlas_group_id="integrated-circuit",
            name="集成电路产业链",
            short_name="集成电路",
            pool_total=4848,
            listed_target=385,
            sort_order=1,
        )
        cls.fr_store.replace_chain_segments("ic", [("集成电路装备", 1007)])

        service_module.AtlasServiceHandler.store = cls.atlas_store
        service_module.AtlasServiceHandler.finreport_store = cls.fr_store
        cls.server = service_module.ThreadingHTTPServer(("127.0.0.1", 0), service_module.AtlasServiceHandler)
        cls.server.daemon_threads = True
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.fr_store.close()
        cls.atlas_store.close()
        service_module.AtlasServiceHandler.finreport_store = None
        cls.tmp.cleanup()

    def request(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None):
        req = urllib.request.Request(self.base + path, method=method, data=body)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_upload_and_compliant_query_flow(self):
        if not SAMPLE_688012.exists():
            self.skipTest("缺少本地样本工作簿 688012")

        raw = SAMPLE_688012.read_bytes()
        qs = urllib.parse.urlencode(
            {
                "stockCode": "688012",
                "chain": "ic",
                "segment": "集成电路装备",
                "shortName": "中微公司",
                "name": SAMPLE_688012.name,
            }
        )
        status, up = self.request(
            "PUT",
            f"/api/finreport/workbook?{qs}",
            body=raw,
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(up["saved"])
        self.assertIn("2026H1", up["periods"])

        # 1. /api/health
        status, health = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["finreport"]["companies"], 1)

        # 2. 轻量目录 /api/finreport/chains（不含全量企业列表）
        status, meta = self.request("GET", "/api/finreport/chains")
        self.assertEqual(status, 200)
        self.assertEqual(meta["source"], "sqlite")
        self.assertNotIn("companies", meta)
        self.assertEqual(meta["totalCompanies"], 1)
        self.assertEqual(meta["chains"]["集成电路"]["segments"][0]["coveredCount"], 1)

        # 3. 服务端真分页 /api/finreport/companies
        status, page = self.request("GET", "/api/finreport/companies?chain=ic&page=1&pageSize=20&sort=rev25_desc")
        self.assertEqual(status, 200)
        self.assertEqual(page["total"], 1)
        self.assertEqual(page["items"][0]["id"], "688012")

        # 4. 参数上限与排序白名单强校验 -> 400
        status, _ = self.request("GET", "/api/finreport/companies?chain=ic&pageSize=500")
        self.assertEqual(status, 400)
        status, _ = self.request("GET", "/api/finreport/companies?chain=ic&sort=bad_col")
        self.assertEqual(status, 400)

        # 5. FTS5 快捷检索 /api/finreport/search
        q_str = urllib.parse.urlencode({"q": "中微", "limit": "10"})
        status, sr = self.request("GET", f"/api/finreport/search?{q_str}")
        self.assertEqual(status, 200)
        self.assertEqual(sr["total"], 1)
        self.assertEqual(sr["items"][0]["id"], "688012")
        status, _ = self.request("GET", "/api/finreport/search?limit=999")
        self.assertEqual(status, 400)

        # 6. 批量对比 IDs
        status, cmp_res = self.request("GET", "/api/finreport/companies?ids=688012")
        self.assertEqual(status, 200)
        self.assertEqual(len(cmp_res["items"]), 1)

        # 7. SQL 下推总览 /api/finreport/chains/ic/overview
        status, ov = self.request("GET", "/api/finreport/chains/ic/overview?agg=avg")
        self.assertEqual(status, 200)
        self.assertEqual(ov["sampleCount"], 1)
        self.assertAlmostEqual(ov["metrics"]["gm"]["v25"], 0.3917, places=3)
        self.assertNotIn("companies", ov)

        # 8. 单户四表与分页勾稽（最新 20261201 四表结构：资产负债27行、利润表27行、现金流33行）
        status, comp = self.request("GET", "/api/finreport/companies/688012")
        self.assertEqual(status, 200)
        self.assertEqual(len(comp["bsC"]), 27)
        self.assertEqual(len(comp["isC"]), 27)
        self.assertEqual(len(comp["cfC"]), 33)
        self.assertEqual(meta["schema"]["bs_rows"][10], "非流动资产合计")
        self.assertEqual(meta["schema"]["bs_rows"][21], "非流动负债合计")
        self.assertEqual(meta["schema"]["is_rows"][3][0], "税金及附加")
        self.assertEqual(meta["schema"]["is_rows"][4][0], "期间费用")

        status, checks = self.request("GET", "/api/finreport/companies/688012/checks?period=2025&page=1&pageSize=5")
        self.assertEqual(status, 200)
        self.assertEqual(len(checks["checks"]), 5)
        self.assertTrue(checks["hasMore"])

        # 9. 三张基础表逐行行业均值 POST /api/finreport/statement-averages
        status, avg_res = self.request(
            "POST",
            "/api/finreport/statement-averages",
            body=json.dumps({"codes": ["688012"], "year": 2025}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(avg_res["sampleCount"], 1)
        self.assertEqual(len(avg_res["bsAvg"]), 27)
        self.assertEqual(len(avg_res["isAvg"]), 27)
        self.assertEqual(len(avg_res["cfAvg"]), 33)
        self.assertIsNotNone(avg_res["bsAvg"][0])
        self.assertIsNotNone(avg_res["isAvg"][0])
        self.assertIsNotNone(avg_res["cfAvg"][0])

        # 10. 不存在的公司返回 404
        status, _ = self.request("GET", "/api/finreport/companies/999999")
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
