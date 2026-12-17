"""FinReportStore 数据库开发标准合规单测：
- Schema v2 版本迁移与 PRAGMA 检查
- 零 SELECT * 静态扫描
- 物化 KPI 表 + 纠偏口径 + 跨链隔离
- Offset 延迟关联分页 + Keyset 游标分页（无重复无漏行）+ 白名单校验
- FTS5 中文单字/多字/前缀检索与注入防呆
- 13 条勾稽规则与服务端勾稽分页
- 多线程 WAL 并发读 + 在线热备 backup() + EXPLAIN QUERY PLAN 核验
"""

from __future__ import annotations

import concurrent.futures
import re
import sqlite3
import tempfile
import unittest
from pathlib import Path

from finreport_parser import parse_basic_workbook
from finreport_review import ReviewRequired
from finreport_store import (
    FinReportStore,
    MAX_PAGE_SIZE,
    SCHEMA_VERSION,
    build_fts_query,
    parse_period_code,
)

STORE_PY = Path(__file__).resolve().parents[1] / "finreport_store.py"
TEMPLATE_XLSX = Path("/Users/matthew/projects/财报/doc/基础分析表20261201.xlsx")
SAMPLE_688012 = Path(
    "/Users/matthew/projects/财报/集成电路/近年财报分析/"
    "009_中微半导体设备（上海）股份有限公司_688012.SH/"
    "中微半导体设备（上海）股份有限公司_688012_财报分析.xlsx"
)
SAMPLE_V2_688008 = Path(
    "/Users/matthew/projects/财报/output/"
    "v2_澜起科技_2023-2025年及2026年半年报/"
    "澜起科技_688008_2023-2025年及2026年半年报_基础分析表.xlsx"
)
SAMPLE_V2_688385 = Path(
    "/Users/matthew/projects/财报/output/v2/全量385家/"
    "004_上海复旦微电子集团股份有限公司_688385.SH/"
    "上海复旦微电子集团股份有限公司_688385_2023-2025+2026H1_基础分析表.xlsx"
)


class FinReportStoreTest(unittest.TestCase):
    def setUp(self):
        # Windows 下线程本地连接可能延迟释放，忽略临时目录清理失败
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "finreport.db"
        self.store = FinReportStore(self.db_path)
        self.store.upsert_chain(
            "ic",
            atlas_group_id="integrated-circuit",
            name="集成电路产业链",
            short_name="集成电路",
            pool_total=4848,
            listed_target=385,
            sort_order=1,
        )
        self.store.replace_chain_segments("ic", [("集成电路装备", 1007), ("集成电路设计", 2056)])
        self.store.upsert_chain(
            "compute",
            atlas_group_id="compute",
            name="算力产业链",
            short_name="算力",
            pool_total=1758,
            listed_target=246,
            sort_order=2,
        )

    def tearDown(self):
        self.store.close()
        try:
            self.tmp.cleanup()
        except OSError:
            # Windows 下线程本地连接可能延迟释放，清理失败不阻断用例
            pass

    def _seed_sample_pool(self, n: int = 12) -> None:
        """造 n 户包含并列营收与 NULL 营收的测试样本，用于验证分页稳定性与游标。"""
        for i in range(1, n + 1):
            code = f"688{i:03d}"
            seg = "集成电路装备" if i % 2 == 1 else "集成电路设计"
            cid = self.store.upsert_company(
                short_name=f"华芯科技{i}",
                full_name=f"上海华芯微电子科技{i}股份有限公司",
                credit_code=f"91310000000000{i:04d}",
                stock_code=code,
                board="科创板",
                region="上海",
            )
            self.store.upsert_company_chain(cid, "ic", is_primary=True, level1_segment=seg)
            # 刻意构造并列值（i=3,4 同为 80 亿）和 NULL 值（i=n）验证 Tie-breaker 和 NULLS LAST
            if i == n:
                rev25 = None
            elif i in (3, 4):
                rev25 = 80.0
            else:
                rev25 = float(100 - i * 5)
            self.store.upsert_balance_sheet(
                cid, "2024", "consolidated", {"total_assets": 200.0, "net_assets": 100.0}
            )
            self.store.upsert_balance_sheet(
                cid, "2025", "consolidated", {"total_assets": 240.0, "net_assets": 120.0}
            )
            self.store.upsert_income_statement(
                cid,
                "2025",
                "consolidated",
                {
                    "revenue": rev25,
                    "cost_of_revenue": (rev25 * 0.6) if rev25 is not None else None,
                    "gross_profit": (rev25 * 0.4) if rev25 is not None else None,
                    "net_profit": (rev25 * 0.15) if rev25 is not None else None,
                },
            )

    def test_zero_select_star_and_schema_version(self):
        # 规范第 14 条：严禁在持久层 SQL 中使用 SELECT * FROM
        src = STORE_PY.read_text(encoding="utf-8")
        matches = re.findall(r"\bSELECT\s+\*\s+FROM\b", src, flags=re.IGNORECASE)
        self.assertEqual(matches, [], f"finreport_store.py 不应出现 SELECT * FROM，命中：{matches}")
        self.assertEqual(self.store.schema_version(), SCHEMA_VERSION)

    def test_parse_period_code(self):
        self.assertEqual(parse_period_code("2023年"), ("2023", 2023, "FY"))
        self.assertEqual(parse_period_code("2025"), ("2025", 2025, "FY"))
        self.assertEqual(parse_period_code("2026年半年报"), ("2026H1", 2026, "H1"))
        self.assertEqual(parse_period_code("2026H1"), ("2026H1", 2026, "H1"))
        self.assertEqual(parse_period_code("2026年三季报"), ("2026Q3", 2026, "Q3"))

    def test_offset_and_cursor_pagination_and_validation(self):
        self._seed_sample_pool(12)

        # 1. Offset 分页遍历全部 12 户（每页 5 户）
        offset_ids: list[str] = []
        for p in (1, 2, 3):
            res = self.store.query_companies_page(chain_key="ic", sort="rev25_desc", page=p, page_size=5)
            self.assertEqual(res["total"], 12)
            self.assertEqual(res["totalPages"], 3)
            offset_ids.extend(item["id"] for item in res["items"])
        self.assertEqual(len(offset_ids), 12)
        self.assertEqual(len(set(offset_ids)), 12)
        # NULL 营收的最后一户应排在最末（NULLS LAST）
        self.assertEqual(offset_ids[-1], "688012")
        # 并列营收（688003 & 688004）必须按 company_id 升序稳定排列
        self.assertLess(offset_ids.index("688003"), offset_ids.index("688004"))

        # 2. Keyset 游标分页必须与 Offset 分页顺序 100% 一致，无重无漏
        cursor_ids: list[str] = []
        cursor = None
        first = self.store.query_companies_page(chain_key="ic", sort="rev25_desc", page=1, page_size=4)
        cursor_ids.extend(item["id"] for item in first["items"])
        cursor = first["nextCursor"]
        while cursor:
            nxt = self.store.query_companies_page(chain_key="ic", sort="rev25_desc", cursor=cursor, page_size=4)
            cursor_ids.extend(item["id"] for item in nxt["items"])
            cursor = nxt["nextCursor"]
        self.assertEqual(cursor_ids, offset_ids)

        # 3. 参数白名单与上限校验
        with self.assertRaises(ValueError):
            self.store.query_companies_page(chain_key="ic", page_size=MAX_PAGE_SIZE + 1)
        with self.assertRaises(ValueError):
            self.store.query_companies_page(chain_key="ic", page=0)
        with self.assertRaises(ValueError):
            self.store.query_companies_page(chain_key="ic", sort="revenue; DROP TABLE fr_company;--")

        # 4. 批量对比 IDs（单次 IN 查询）
        cmp_res = self.store.query_companies_page(ids=["688004", "688001"])
        self.assertEqual([x["id"] for x in cmp_res["items"]], ["688004", "688001"])

    def test_fts5_search_and_injection_safety(self):
        self._seed_sample_pool(6)
        # 中文单字、多字、代码前缀均应走 FTS5 命中
        r1 = self.store.search_companies(query="微电", limit=10)
        self.assertEqual(r1["total"], 6)
        r2 = self.store.search_companies(query="688003", limit=10)
        self.assertEqual([x["id"] for x in r2["items"]], ["688003"])
        r3 = self.store.search_companies(query="装备 华芯", limit=10)
        self.assertEqual(r3["total"], 3)
        # 特殊注入字符应安全清洗，不抛 FTS5 语法错
        safe_q = build_fts_query('华芯" OR (1=1) -- *^:')
        self.assertNotIn("(", safe_q)
        r4 = self.store.search_companies(query='华芯" OR (1=1) --', limit=10)
        self.assertIsInstance(r4["items"], list)

    def test_primary_chain_isolation_reconciliation_pagination_and_kpi(self):
        cid_a = self.store.upsert_company(
            short_name="甲微电子",
            full_name="甲微电子股份有限公司",
            credit_code="91310000000000001A",
            stock_code="688001",
            board="科创板",
            region="上海",
        )
        self.store.upsert_company_chain(cid_a, "ic", is_primary=True, level1_segment="集成电路装备", tier="行业龙头")
        self.store.upsert_company_chain(
            cid_a, "compute", is_primary=False, level1_segment="计算芯片", cross_label="算力 · 计算芯片"
        )
        self.store.upsert_balance_sheet(
            cid_a,
            "2024",
            "consolidated",
            {
                "total_assets": 200.0,
                "net_assets": 100.0,
                "debt_ratio": 0.5,
                "current_assets_total": 120.0,
                "noncurrent_assets_total": 80.0,
                "current_liabilities_total": 70.0,
                "noncurrent_liabilities_total": 30.0,
            },
        )
        self.store.upsert_balance_sheet(
            cid_a,
            "2025",
            "consolidated",
            {
                "total_assets": 250.0,
                "net_assets": 140.0,
                "debt_ratio": 0.44,
                "current_assets_total": 150.0,
                "noncurrent_assets_total": 100.0,
                "current_liabilities_total": 80.0,
                "noncurrent_liabilities_total": 30.0,
            },
        )
        self.store.upsert_balance_sheet(
            cid_a,
            "2026H1",
            "consolidated",
            {"total_assets": 260.0, "net_assets": 148.0, "current_assets_total": 155.0, "noncurrent_assets_total": 105.0},
        )
        self.store.upsert_income_statement(
            cid_a,
            "2025",
            "consolidated",
            {
                "revenue": 120.0,
                "cost_of_revenue": 72.0,
                "gross_profit": 48.0,
                "core_operating_profit": 20.0,
                "noncore_operating_items": 2.0,
                "operating_profit": 22.0,
                "nonoperating_income": 1.0,
                "nonoperating_expense": 0.0,
                "total_profit": 23.0,
                "net_profit": 18.0,
                "parent_net_profit": 17.0,
            },
        )
        self.store.upsert_cash_flow(
            cid_a,
            "2025",
            "consolidated",
            {
                "operating_net_cashflow": 24.0,
                "operating_cash_in_total": 130.0,
                "operating_cash_out_total": 106.0,
                "investing_net_cashflow": -10.0,
                "investing_cash_in_total": 5.0,
                "investing_cash_out_total": 15.0,
                "financing_net_cashflow": 2.0,
                "financing_cash_in_total": 10.0,
                "financing_cash_out_total": 8.0,
            },
        )
        self.store.replace_revenue_composition(
            cid_a,
            [
                {
                    "period_code": "2025",
                    "product_name": "刻蚀设备",
                    "revenue": 120.0,
                    "revenue_share": 1.0,
                    "cost": 72.0,
                    "gross_profit": 48.0,
                    "gross_margin": 0.4,
                    "gross_profit_share": 1.0,
                    "display_order": 0,
                }
            ],
        )

        # B 公司：负净资产，检验 ROE 自动置 NULL + 整体法合计
        cid_b = self.store.upsert_company(
            short_name="乙芯片",
            full_name="乙芯片科技有限公司",
            credit_code="91310000000000002B",
            stock_code="688002",
        )
        self.store.upsert_company_chain(cid_b, "ic", is_primary=True, level1_segment="集成电路设计")
        self.store.upsert_balance_sheet(cid_b, "2024", "consolidated", {"total_assets": 50.0, "net_assets": -10.0})
        self.store.upsert_balance_sheet(cid_b, "2025", "consolidated", {"total_assets": 45.0, "net_assets": -15.0})
        self.store.upsert_income_statement(
            cid_b, "2025", "consolidated", {"revenue": 30.0, "cost_of_revenue": 24.0, "gross_profit": 6.0, "net_profit": -5.0}
        )

        checks = self.store.compute_and_store_reconciliation(cid_a)
        c25 = {c["check_code"]: c["status"] for c in checks if c["period_code"] == "2025" and c["scope"] == "consolidated"}
        for code in (
            "bs_assets_sum",
            "bs_liab_sum",
            "is_noncore_match",
            "is_total_profit",
            "is_rev_sum",
            "is_cost_sum",
            "is_gp_sum",
            "cf_operating_net",
            "cf_investing_net",
            "cf_financing_net",
            "rev_line_gp",
            "rev_line_gm",
            "rev_gp_share_sum",
        ):
            self.assertEqual(c25[code], "pass", f"2025 check {code} should pass")

        # 服务端勾稽分页 + 状态过滤
        rec_p1 = self.store.read_reconciliation("688001", period_code="2025", status="pass", page=1, page_size=5)
        self.assertEqual(len(rec_p1["checks"]), 5)
        self.assertTrue(rec_p1["hasMore"])
        self.assertEqual(rec_p1["total"], 13)

        # 单户详情含上下户指针、最新四表结构及 2026H1
        detail_a = self.store.read_company_detail("688001")
        self.assertEqual(len(detail_a["bsC"]), 27)
        self.assertEqual(len(detail_a["isC"]), 27)
        self.assertEqual(len(detail_a["cfC"]), 33)
        self.assertAlmostEqual(detail_a["bsC"][10][3], 100.0, places=4)  # 非流动资产合计
        self.assertAlmostEqual(detail_a["bsC"][21][3], 30.0, places=4)  # 非流动负债合计
        self.assertAlmostEqual(detail_a["halfYear"]["bsC"][10], 105.0, places=4)
        self.assertAlmostEqual(detail_a["kpi"]["gm25"], 0.4, places=4)
        self.assertAlmostEqual(detail_a["kpi"]["roe25"], 18.0 / 120.0, places=4)
        self.assertEqual(detail_a["nextCompany"]["id"], "688002")
        self.assertEqual(detail_a["halfYear"]["periodCode"], "2026H1")

        detail_b = self.store.read_company_detail("688002")
        self.assertIsNone(detail_b["kpi"]["roe25"])

        # 跨链隔离 & 整体法合计
        ov_no_cross = self.store.read_overview("compute", include_cross=False)
        self.assertEqual(ov_no_cross["sampleCount"], 0)
        self.assertEqual(ov_no_cross["crossChainAvailableCount"], 1)
        ov_with_cross = self.store.read_overview("compute", include_cross=True)
        self.assertEqual(ov_with_cross["sampleCount"], 1)
        ov_sum = self.store.read_overview("ic", agg="sum")
        self.assertAlmostEqual(ov_sum["metrics"]["rev"]["v25"], 150.0, places=4)
        self.assertAlmostEqual(ov_sum["metrics"]["gm"]["v25"], 0.36, places=4)

    def test_wal_concurrent_reads_backup_and_explain(self):
        self._seed_sample_pool(10)
        self.store.analyze()

        # 8 线程并发读，验证 threading.local 连接隔离无锁冲突
        def worker(i: int):
            p = self.store.query_companies_page(chain_key="ic", page=1, page_size=5)
            s = self.store.search_companies(query="华芯", limit=5)
            o = self.store.read_overview("ic", agg="avg")
            return p["total"], s["total"], o["sampleCount"]

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(worker, range(16)))
        for total_p, total_s, cnt_o in results:
            self.assertEqual((total_p, total_s, cnt_o), (10, 10, 10))

        # EXPLAIN QUERY PLAN 验证走索引 / FTS5 倒排索引
        plans = self.store.explain_core_queries(year=2025)
        self.assertTrue(any("VIRTUAL TABLE INDEX" in line for line in plans["fts5_search"]))
        self.assertTrue(any("ix_fr_recon_company_period_status" in line for line in plans["reconciliation_page"]))

        # 在线热备 backup() 产出可读且数据一致的独立库
        bak_path = Path(self.tmp.name) / "backup" / "finreport_bak.db"
        self.store.backup_to(bak_path)
        self.assertTrue(bak_path.exists())
        bak_conn = sqlite3.connect(str(bak_path))
        try:
            self.assertEqual(bak_conn.execute("SELECT COUNT(*) FROM fr_company").fetchone()[0], 10)
            self.assertEqual(bak_conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        finally:
            bak_conn.close()

    def test_parse_real_template_and_sample_workbook(self):
        if TEMPLATE_XLSX.exists():
            parsed_tpl = parse_basic_workbook(TEMPLATE_XLSX)
            self.assertIn("复旦微电子", parsed_tpl["companyTitle"])

        if SAMPLE_688012.exists():
            parsed = parse_basic_workbook(SAMPLE_688012)
            res = self.store.save_parsed_workbook(
                parsed,
                company_meta={
                    "short_name": "中微公司",
                    "full_name": "中微半导体设备（上海）股份有限公司",
                    "stock_code": "688012",
                    "board": "科创板",
                },
                chain_memberships=[{"chain_code": "ic", "is_primary": True, "level1_segment": "集成电路装备"}],
                file_name=SAMPLE_688012.name,
            )
            self.assertGreaterEqual(res["checksPassed"], 70)
            detail = self.store.read_company_detail("688012")
            self.assertAlmostEqual(detail["kpi"]["gm25"], 0.3917, places=3)
            self.assertEqual(detail["halfYear"]["periodCode"], "2026H1")
            hit = self.store.search_companies(query="中微", limit=10)
            self.assertEqual([x["id"] for x in hit["items"]], ["688012"])

    def test_parse_v2_halfyear_workbook_and_preserve_ext_cols(self):
        if not SAMPLE_V2_688008.exists():
            self.skipTest("v2 半年报样本文件不存在")

        parsed = parse_basic_workbook(SAMPLE_V2_688008)
        self.assertEqual(parsed["templateVer"], "v2_20261201")
        self.assertEqual(parsed["stockCode"], "688008")
        self.assertEqual(parsed["stockSymbol"], "688008.SH")
        self.assertEqual(parsed["companyTitle"], "澜起科技股份有限公司")
        self.assertIn(("2026H1", "consolidated"), parsed["bs"])
        self.assertIn(("2026H1", "consolidated"), parsed["is"])
        self.assertIn(("2026H1", "consolidated"), parsed["cf"])

        # 先预置一份含可选扩展列（parent_equity / depreciation）及旧值（cash_to_employees=None）的记录
        cid = self.store.upsert_company(
            short_name="澜起科技",
            full_name="澜起科技股份有限公司",
            stock_code="688008",
            stock_symbol="688008.SH",
            board="科创板",
        )
        self.store.upsert_company_chain(cid, "ic", is_primary=True, level1_segment="集成电路设计")
        self.store.upsert_balance_sheet(
            cid,
            "2025",
            "consolidated",
            {"total_assets": 100.0, "parent_equity": 129.2372},
        )
        self.store.upsert_cash_flow(
            cid,
            "2025",
            "consolidated",
            {"operating_net_cashflow": 1.0, "cash_to_employees": None, "depreciation": 0.8946},
        )

        # 复核后采用 v2 半年报工作簿的非空标准列，5 个可选扩展列应通过 COALESCE 保留
        arguments = dict(
            parsed=parsed,
            company_meta={
                "short_name": "澜起科技",
                "full_name": parsed["companyTitle"],
                "stock_code": parsed["stockCode"],
                "stock_symbol": parsed["stockSymbol"],
                "board": "科创板",
            },
            chain_memberships=[{"chain_code": "ic", "is_primary": True, "level1_segment": "集成电路设计"}],
            file_name=SAMPLE_V2_688008.name,
        )
        with self.assertRaises(ReviewRequired) as pending:
            self.store.save_parsed_workbook(**arguments)
        res = self.store.save_parsed_workbook(**arguments, review_token=pending.exception.review["token"])
        self.assertGreaterEqual(res["checksPassed"], 73)

        detail = self.store.read_company_detail("688008")
        self.assertAlmostEqual(detail["kpi"]["rev25"], 54.5632, places=3)
        self.assertAlmostEqual(detail["kpi"]["gm25"], 0.6223, places=3)
        self.assertEqual(detail["halfYear"]["periodCode"], "2026H1")
        self.assertEqual(detail["reconciliation"]["summary"].get("fail", 0), 0)
        self.assertEqual(detail["reconciliation"]["summary"].get("warn", 0), 0)

        # 验证批次版本、v2 标准列更新以及扩展列保留
        conn = sqlite3.connect(str(self.db_path))
        try:
            tpl_ver = conn.execute(
                "SELECT template_ver FROM fr_import_batch WHERE batch_id = ?", (res["batchId"],)
            ).fetchone()[0]
            self.assertEqual(tpl_ver, "v2_20261201")

            ta, pe = conn.execute(
                "SELECT total_assets, parent_equity FROM fr_balance_sheet "
                "WHERE company_id = ? AND period_code = '2025' AND scope = 'consolidated'",
                (cid,),
            ).fetchone()
            self.assertAlmostEqual(ta, 137.4815, places=3)
            self.assertAlmostEqual(pe, 129.2372, places=4)

            emp_cash, depr = conn.execute(
                "SELECT cash_to_employees, depreciation FROM fr_cash_flow "
                "WHERE company_id = ? AND period_code = '2025' AND scope = 'consolidated'",
                (cid,),
            ).fetchone()
            self.assertAlmostEqual(emp_cash, 6.7784, places=3)
            self.assertAlmostEqual(depr, 0.8946, places=4)

            rev_share_sum, gp_share_sum = conn.execute(
                "SELECT SUM(revenue_share), SUM(gross_profit_share) FROM fr_revenue_composition "
                "WHERE company_id = ? AND period_code = '2025' AND dim_type = 'product'",
                (cid,),
            ).fetchone()
            self.assertAlmostEqual(rev_share_sum, 1.0, places=4)
            self.assertAlmostEqual(gp_share_sum, 1.0, places=4)
        finally:
            conn.close()

    def test_homepage_skeleton_l1_l2_sync_and_subsegment_filter(self):
        from finreport_atlas_sync import (
            HOMEPAGE_INDUSTRIES_DIR,
            resolve_company_homepage_memberships,
            sync_homepage_skeleton_to_store,
        )

        if not (HOMEPAGE_INDUSTRIES_DIR / "ic-chain.json").exists():
            self.skipTest("主页 *-chain.json 文件不存在")

        catalogs = sync_homepage_skeleton_to_store(self.store, atlas_db_path=None)
        meta = self.store.read_chains_meta()
        self.assertEqual(meta["schemaVersion"], SCHEMA_VERSION)
        self.assertEqual(meta["chains"]["集成电路"]["poolTotal"], 4477)
        self.assertEqual(meta["chains"]["集成电路"]["level1Count"], 7)
        self.assertEqual(meta["chains"]["集成电路"]["level2Count"], 18)
        self.assertEqual(meta["chains"]["储能"]["level1Count"], 7)
        self.assertEqual(meta["chains"]["储能"]["level2Count"], 24)
        self.assertEqual(meta["chains"]["算力"]["level1Count"], 4)
        self.assertEqual(meta["chains"]["算力"]["level2Count"], 17)

        # 解析澜起科技与芯原股份：验证与主页完全一致的一二级环节与算力跨链归属
        r_lq = resolve_company_homepage_memberships(
            catalogs, stock_code="688008", full_name="澜起科技股份有限公司", short_name="澜起科技"
        )
        self.assertTrue(r_lq["matched"])
        self.assertEqual(r_lq["memberships"][0]["chain_code"], "ic")
        self.assertEqual(r_lq["memberships"][0]["level1_segment"], "集成电路设计")
        self.assertEqual(r_lq["memberships"][0]["level2_segment"], "数字电路芯片")
        self.assertEqual(len(r_lq["memberships"]), 2)
        self.assertEqual(r_lq["memberships"][1]["chain_code"], "compute")
        self.assertEqual(r_lq["memberships"][1]["level1_segment"], "算力芯片与核心器件")
        self.assertEqual(r_lq["memberships"][1]["level2_segment"], "存储与内存接口")

        r_xy = resolve_company_homepage_memberships(
            catalogs, stock_code="688521", full_name="芯原微电子（上海）股份有限公司", short_name="芯原股份"
        )
        self.assertTrue(r_xy["matched"])
        self.assertEqual(r_xy["memberships"][0]["level2_segment"], "工具软件")
        self.assertEqual(r_xy["memberships"][1]["level2_segment"], "AI芯片与加速卡")

        # 写入两户企业并验证二级环节 SQL 下推筛选与算力跨链实况覆盖计数
        cid_lq = self.store.upsert_company(
            short_name="澜起科技", full_name="澜起科技股份有限公司", stock_code="688008"
        )
        self.store.replace_company_chains(cid_lq, r_lq["memberships"])
        self.store.upsert_income_statement(cid_lq, "2025", "consolidated", {"revenue": 54.56})

        cid_xy = self.store.upsert_company(
            short_name="芯原股份", full_name="芯原微电子（上海）股份有限公司", stock_code="688521"
        )
        self.store.replace_company_chains(cid_xy, r_xy["memberships"])
        self.store.upsert_income_statement(cid_xy, "2025", "consolidated", {"revenue": 31.52})

        pg_l2 = self.store.query_companies_page(
            chain_key="集成电路", segment="集成电路设计", sub_segment="数字电路芯片"
        )
        self.assertEqual([x["id"] for x in pg_l2["items"]], ["688008"])
        ov_l2 = self.store.read_overview("集成电路", segment="集成电路设计", sub_segment="数字电路芯片")
        self.assertEqual(ov_l2["sampleCount"], 1)
        self.assertAlmostEqual(ov_l2["metrics"]["rev"]["v25"], 54.56, places=2)

        # 算力链开启跨链协入：一级与二级 coveredCount 必须实时点亮，卡片环节显示算力链对应环节
        ov_cp = self.store.read_overview("算力", include_cross=True)
        self.assertEqual(ov_cp["sampleCount"], 2)
        chip_l1 = next(s for s in ov_cp["segments"] if s["name"] == "算力芯片与核心器件")
        self.assertEqual(chip_l1["coveredCount"], 2)
        mem_l2 = next(c for c in chip_l1["children"] if c["name"] == "存储与内存接口")
        self.assertEqual(mem_l2["coveredCount"], 1)
        pg_cp = self.store.query_companies_page(
            chain_key="算力", segment="算力芯片与核心器件", sub_segment="存储与内存接口", include_cross=True
        )
        self.assertEqual([x["id"] for x in pg_cp["items"]], ["688008"])
        self.assertEqual(pg_cp["items"][0]["seg"], "算力芯片与核心器件")
        self.assertEqual(pg_cp["items"][0]["subSeg"], "存储与内存接口")

    def test_parse_v2_batch_business_revenue_header(self):
        if not SAMPLE_V2_688385.exists():
            self.skipTest("v2 批量样本 688385 不存在")
        parsed = parse_basic_workbook(SAMPLE_V2_688385)
        self.assertEqual(parsed["templateVer"], "v2_20261201")
        self.assertEqual(parsed["stockCode"], "688385")
        self.assertIn(("2026H1", "consolidated"), parsed["bs"])
        # 验证 Sheet 4 列头为「按业务分类」时完整解析 6 条业务线 × 3 年 = 18 行
        filled = [r for r in parsed["rev_prod_rows"] if not r.get("is_unfilled")]
        self.assertEqual(len(filled), 18)
        rev25_sum = sum(r["revenue"] for r in filled if r["period_code"] == "2025" and r["revenue"] is not None)
        self.assertAlmostEqual(rev25_sum, parsed["is"][("2025", "consolidated")]["revenue"], places=2)


if __name__ == "__main__":
    unittest.main()
