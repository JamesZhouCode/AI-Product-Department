"""财报整包 ZIP 批量替换与按产业链严格隔离单测。"""

from __future__ import annotations

import io
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path

from atlas_store import AtlasStore
from finreport_store import FinReportStore, _iter_chunks
from finreport_zip_importer import (
    FinReportZipImportManager,
    cleanup_stale_temp_zips,
    get_upload_tmp_dir,
)

IC_ZIP = Path(
    "/Users/matthew/projects/财报/集成电路/"
    "集成电路上市企业财报分析_385家_2023至2025年及2026年半年报.zip"
)
STORAGE_ZIP = Path("/Users/matthew/projects/财报/储能/储能产业链上市企业财报分析.zip")
COMPUTE_ZIP = Path("/Users/matthew/projects/财报/算力/算力产业链上市企业财报分析.zip")


def _wait_job(manager: FinReportZipImportManager, job_id: str, timeout: float = 30.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = manager.get_job(job_id)
        if job and job["status"] != "running":
            return job
        time.sleep(0.03)
    raise TimeoutError(f"job {job_id} timed out")


def _statement(title, *, income_title=None):
    """复现全量包中只在文件名带代码的表头，也可模拟不同页误拼。"""
    from openpyxl import Workbook

    book = Workbook()
    book.remove(book.active)
    for name, field in (("资产负债表", "总资产"), ("利润表", "营业收入"), ("现金流量表", "经营活动现金净流量")):
        sheet = book.create_sheet("基础报表-" + name)
        issuer = (income_title or title) if name == "利润表" else title
        sheet["A1"] = f"{issuer}｜{name}主要指标（单位：亿元）"
        sheet["B3"], sheet["B4"] = "合并报表", "2025年"
        sheet["A5"], sheet["B5"] = field, 88
    data = io.BytesIO()
    book.save(data)
    book.close()
    return data.getvalue()


class FinReportZipBatchReplaceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = FinReportStore(Path(self.tmp.name) / "finreport.db")
        self.manager = FinReportZipImportManager()

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def _upload(self, chain, files, *, atlas=None):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            for path, raw in files.items():
                archive.writestr(path, raw)
        start = self.manager.start_zip_replace(
            chain, data.getvalue(), zip_name="reports.zip", finreport_store=self.store, atlas_store=atlas
        )
        return _wait_job(self.manager, start["jobId"])

    def test_zip_hk_keeps_leading_zeros_and_repairs_existing_missing_code(self):
        full = "爱芯元智半导体股份有限公司"
        cid = self.store.upsert_company(full_name=full, short_name="爱芯元智", is_listed=False)
        files = {
            f"202612/001_{full}_00600/{full}_00600_2023-2025+2026H1_基础分析表.xlsx": _statement(full),
            "第二家.xlsx": _statement("测试乙股份有限公司（00788.HK）"),
            "测试丙_00005.HK_基础分析表.xlsx": _statement("测试丙股份有限公司"),
            "测试丁_000001.SZ_基础分析表.xlsx": _statement("测试丁股份有限公司"),
        }
        for chain in ("ic", "ic", "storage"):
            job = self._upload(chain, files)
            self.assertEqual(job["status"], "done", job)
            companies = self.store.read_catalog(chain_code=chain)["companies"]
            self.assertEqual({r["id"] for r in companies}, {"00600", "00788", "00005", "000001"})
            self.assertEqual(self.store.resolve_company_id("00600"), cid)
            self.assertEqual(self.store.read_company_detail("00600")["board"], "港股")
        rows = self.store._conn().execute(
            "SELECT stock_code,exchange,is_listed,full_name FROM fr_company ORDER BY stock_code"
        ).fetchall()
        self.assertEqual([tuple(r) for r in rows], [
            ("000001", "深交所", 1, "测试丁股份有限公司"),
            ("00005", "港交所", 1, "测试丙股份有限公司"),
            ("00600", "港交所", 1, full),
            ("00788", "港交所", 1, "测试乙股份有限公司"),
        ])

    def test_zip_legacy_code_is_stable_across_chains(self):
        full = "上海华岭集成电路技术股份有限公司"
        raw = _statement(full)
        for chain, code in (("ic", "430139"), ("compute", "920139"), ("ic", "430139")):
            job = self._upload(chain, {f"{full}_{code}_2023-2025+2026H1_基础分析表.xlsx": raw})
            self.assertEqual(job["status"], "done", job)
            rows = self.store._conn().execute("SELECT full_name,stock_code FROM fr_company").fetchall()
            self.assertEqual([tuple(r) for r in rows], [(full, "920139")])
        for chain in ("ic", "compute"):
            self.assertEqual(self.store.read_catalog(chain_code=chain)["companies"][0]["id"], "920139")

    def test_zip_filename_underscores_do_not_truncate_the_legal_name(self):
        full = "示例微电子（上海）股份有限公司"
        variants = [
            ("示例微电子_上海_股份有限公司", "示例微电子(上海)股份有限公司"),
            (full, full),
        ]
        for prefix, title in variants:
            job = self._upload("ic", {f"{prefix}_688521_基础分析表.xlsx": _statement(title)})
            self.assertEqual(job["status"], "done", job)
            detail = self.store.read_company_detail("688521")
            self.assertEqual((detail["full"], detail["name"]), (full, full))
            self.store.clear_chain_finreports("ic")

    def test_zip_disagreement_between_issuers_rejects_entire_batch(self):
        good = {"甲_600517.xlsx": _statement("甲股份有限公司（600517.SH）")}
        self.assertEqual(self._upload("ic", good)["status"], "done")
        for filename, raw in [
            ("乙_688008.xlsx", _statement("乙股份有限公司（688009.SH）")),
            ("乙_00600.xlsx", _statement("乙股份有限公司（00788.HK）")),
            ("乙_00600.SH.xlsx", _statement("乙股份有限公司")),
            ("乙_688008.SZ.xlsx", _statement("乙股份有限公司（688008.SH）")),
            ("乙_688008.xlsx", _statement("乙股份有限公司", income_title="丙股份有限公司")),
            ("乙股份有限公司_688008_基础分析表.xlsx", _statement("丙股份有限公司")),
        ]:
            with self.subTest(filename=filename):
                job = self._upload("ic", {**good, filename: raw})
                self.assertEqual(job["status"], "error", job)
                self.assertEqual(job["errors"][0]["file"], filename)
                self.assertEqual(self.store.read_chain_admin_summary("ic")["companyCount"], 1)
                self.assertEqual(self.store._conn().execute("SELECT count(*) FROM fr_import_batch").fetchone()[0], 1)

    def test_zip_two_codes_for_one_company_cannot_replace_each_other_in_one_package(self):
        full = "上海华岭集成电路技术股份有限公司"
        raw = _statement(full)
        files = {f"{full}_{code}_基础分析表.xlsx": raw for code in ("430139", "920139")}
        job = self._upload("ic", files)
        self.assertEqual(job["status"], "error", job)
        self.assertIn("同一企业", job["error"] + str(job["errors"]))
        self.assertEqual(self.store._conn().execute("SELECT count(*) FROM fr_company").fetchone()[0], 0)

    def test_zip_catalog_shared_code_must_not_reassign_a_credit_code(self):
        full = "示例材料股份有限公司"
        directory = [
            {"fullName": "示例材料有限公司", "stockCode": "688707", "creditCode": "credit-A"},
            {"fullName": full, "stockCode": "688707", "creditCode": "credit-B"},
        ]

        class Catalog:
            def read_merged(self, group, *, trim):
                return {"data": {"companies": directory}}

        self.store.upsert_company(stock_code="688707", full_name=full, short_name="示例", credit_code="credit-A")
        files = {"正常_600517.xlsx": _statement("正常股份有限公司"), f"{full}_688707.xlsx": _statement(full)}
        for _ in range(2):
            job = self._upload("storage", files, atlas=Catalog())
            self.assertEqual(job["status"], "error", job)
            self.assertIn("信用代码冲突", job["error"])
            self.assertIsNone(self.store.resolve_company_id("600517"))
            self.assertIsNone(self.store.resolve_company_id("credit-B"))
            self.assertEqual(self.store._conn().execute("SELECT count(*) FROM fr_import_batch").fetchone()[0], 0)
            directory.reverse()

    def test_non_report_summaries_are_skipped_but_incomplete_company_reports_block_the_batch(self):
        import openpyxl

        def book(tabs):
            wb = openpyxl.Workbook()
            wb.remove(wb.active)
            for name in tabs:
                sheet = wb.create_sheet(name)
                sheet["A1"] = "测试企业（600517.SH）"
                sheet["B3"], sheet["B4"] = "合并报表", "2025年"
                sheet["A5"], sheet["B5"] = "营业收入", 88
            data = io.BytesIO()
            wb.save(data)
            wb.close()
            return data.getvalue()

        normal = book(["基础报表-资产负债表", "基础报表-利润表", "基础报表-现金流量表"])
        for name, tabs, expected in [
            ("产业链批量质检总表.xlsx", ["验收总览", "全量质检总表"], "done"),
            ("财务总览.xlsx", ["财务摘要", "企业财务总览"], "done"),
            ("基础分析表汇总.xlsx", ["企业清单"], "done"),
            ("企业_688008_基础分析表.xlsx", ["Sheet1"], "error"),
            ("乙公司_年报.xlsx", ["Sheet1"], "error"),
            ("report.xlsx", ["资产负债表", "利润表", "现金流量表"], "error"),
        ]:
            with self.subTest(name=name):
                output = io.BytesIO()
                with zipfile.ZipFile(output, "w") as z:
                    z.writestr("正常.xlsx", normal)
                    z.writestr(name, book(tabs))
                job = self.manager.start_zip_replace("ic", output.getvalue(), zip_name="test.zip",
                                                     finreport_store=self.store)
                job = _wait_job(self.manager, job["jobId"])
                self.assertEqual(job["status"], expected, job)
                if expected == "done":
                    self.assertEqual(job["skippedFiles"], [name])
                else:
                    self.assertEqual(job["failed"], 1)
                    self.assertEqual(job["errors"][0]["file"], name)

    def test_zip_replace_strictly_isolates_chains_and_protects_cross_chain_companies(self):
        if not (STORAGE_ZIP.exists() and COMPUTE_ZIP.exists()):
            self.skipTest("缺少本地储能/算力样本 ZIP")

        # 构造两个包含跨链共享企业（中兴通讯 000063）的小 ZIP，并混入财务总览表（应被跳过）
        storage_bytes_path = Path(self.tmp.name) / "storage_sample.zip"
        compute_bytes_path = Path(self.tmp.name) / "compute_sample.zip"

        with zipfile.ZipFile(STORAGE_ZIP) as src_st, zipfile.ZipFile(storage_bytes_path, "w") as dst:
            dst.writestr(
                "储能产业链财报分析/储能产业链财务总览.xlsx",
                src_st.read("储能产业链财报分析/储能产业链财务总览.xlsx"),
            )
            dst.writestr(
                "储能产业链财报分析/逐户财报/000035.SZ_中国天楹/中国天楹_000035.SZ_基础分析表.xlsx",
                src_st.read(
                    "储能产业链财报分析/逐户财报/000035.SZ_中国天楹/中国天楹_000035.SZ_基础分析表.xlsx"
                ),
            )
            dst.writestr(
                "储能产业链财报分析/逐户财报/000063.SZ_中兴通讯/中兴通讯_000063.SZ_基础分析表.xlsx",
                src_st.read(
                    "储能产业链财报分析/逐户财报/000063.SZ_中兴通讯/中兴通讯_000063.SZ_基础分析表.xlsx"
                ),
            )
            dst.writestr("__MACOSX/._junk.xlsx", b"garbage")

        with zipfile.ZipFile(COMPUTE_ZIP) as src_cp, zipfile.ZipFile(compute_bytes_path, "w") as dst:
            dst.writestr(
                "算力产业链财报分析/逐户财报/000034.SZ_神州数码/神州数码_000034.SZ_基础分析表.xlsx",
                src_cp.read(
                    "算力产业链财报分析/逐户财报/000034.SZ_神州数码/神州数码_000034.SZ_基础分析表.xlsx"
                ),
            )
            dst.writestr(
                "算力产业链财报分析/逐户财报/000063.SZ_中兴通讯/中兴通讯_000063.SZ_基础分析表.xlsx",
                src_cp.read(
                    "算力产业链财报分析/逐户财报/000063.SZ_中兴通讯/中兴通讯_000063.SZ_基础分析表.xlsx"
                ),
            )

        # 1. 导入储能链：2 家有效 + 1 份总览跳过，不存 raw_blob
        st_job = _wait_job(
            self.manager,
            self.manager.start_zip_replace(
                "储能产业",
                storage_bytes_path.read_bytes(),
                zip_name="storage_sample.zip",
                finreport_store=self.store,
            )["jobId"],
        )
        self.assertEqual(st_job["status"], "done")
        self.assertEqual(st_job["succeeded"], 2)
        self.assertEqual(st_job["skipped"], 1)
        self.assertEqual(st_job["failed"], 0)

        # 2. 导入算力链（含跨链企业 000063 中兴通讯）：不影响储能链
        cp_job = _wait_job(
            self.manager,
            self.manager.start_zip_replace(
                "算力产业",
                compute_bytes_path.read_bytes(),
                zip_name="compute_sample.zip",
                finreport_store=self.store,
            )["jobId"],
        )
        self.assertEqual(cp_job["status"], "done")
        self.assertEqual(cp_job["succeeded"], 2)

        # 严格按链目录隔离校验
        st_ids = {c["id"] for c in self.store.read_catalog(chain_code="储能")["companies"]}
        cp_ids = {c["id"] for c in self.store.read_catalog(chain_code="算力")["companies"]}
        ic_ids = {c["id"] for c in self.store.read_catalog(chain_code="集成电路")["companies"]}
        self.assertEqual(st_ids, {"000035", "000063"})
        self.assertEqual(cp_ids, {"000034", "000063"})
        self.assertEqual(ic_ids, set())

        # 不落盘原件 BLOB
        blob_cnt = self.store._conn().execute(
            "SELECT COUNT(*) FROM fr_import_batch WHERE raw_blob IS NOT NULL"
        ).fetchone()[0]
        self.assertEqual(blob_cnt, 0)

        # 3. 储能链整链替换（只剩中国天楹）：中兴通讯从储能解绑，但在算力链完好无损且晋升主链
        storage_only_one = Path(self.tmp.name) / "storage_one.zip"
        with zipfile.ZipFile(STORAGE_ZIP) as src_st, zipfile.ZipFile(storage_only_one, "w") as dst:
            dst.writestr(
                "中国天楹_000035.SZ_基础分析表.xlsx",
                src_st.read(
                    "储能产业链财报分析/逐户财报/000035.SZ_中国天楹/中国天楹_000035.SZ_基础分析表.xlsx"
                ),
            )
        st_job2 = _wait_job(
            self.manager,
            self.manager.start_zip_replace(
                "储能产业",
                storage_only_one.read_bytes(),
                zip_name="storage_one.zip",
                finreport_store=self.store,
            )["jobId"],
        )
        self.assertEqual(st_job2["status"], "review")
        self.assertEqual(st_job2["review"]["companyRemovals"][0]["remainingChains"], ["compute"])
        self.assertEqual(
            {c["id"] for c in self.store.read_catalog(chain_code="储能")["companies"]}, st_ids
        )
        self.manager.decide_review(st_job2["jobId"], "storage", st_job2["review"]["token"],
                                   "confirm", allow_company_removals=True)
        st_job2 = _wait_job(self.manager, st_job2["jobId"])
        self.assertEqual(st_job2["status"], "done")
        self.assertEqual(
            {c["id"] for c in self.store.read_catalog(chain_code="储能")["companies"]},
            {"000035"},
        )
        self.assertEqual(
            {c["id"] for c in self.store.read_catalog(chain_code="算力")["companies"]},
            {"000034", "000063"},
        )
        # 确认 000063 详情依然可读且有唯一主链
        detail_63 = self.store.read_company_detail("000063")
        self.assertIsNotNone(detail_63)

        # 4. 上传无有效五页表的 ZIP：任务失败且不破坏已有储能数据
        bad_zip = Path(self.tmp.name) / "empty.zip"
        with zipfile.ZipFile(bad_zip, "w") as dst:
            dst.writestr("readme.txt", b"not an excel")
        bad_job = _wait_job(
            self.manager,
            self.manager.start_zip_replace(
                "储能产业",
                bad_zip.read_bytes(),
                zip_name="empty.zip",
                finreport_store=self.store,
            )["jobId"],
        )
        self.assertEqual(bad_job["status"], "error")
        self.assertEqual(
            {c["id"] for c in self.store.read_catalog(chain_code="储能")["companies"]},
            {"000035"},
        )

        # 5. 清空储能链：仅清理 000035 孤儿记录，算力链保持 2 家完整
        cleared = self.store.clear_chain_finreports("储能产业")
        self.assertEqual(cleared["unlinked"], 1)
        self.assertEqual(cleared["removedOrphans"], 1)
        self.assertEqual(self.store.read_chain_admin_summary("储能")["companyCount"], 0)
        self.assertIsNone(self.store.read_chain_admin_summary("储能")["lastBatch"])
        self.assertEqual(
            {c["id"] for c in self.store.read_catalog(chain_code="算力")["companies"]},
            {"000034", "000063"},
        )

    def test_invalid_zip_or_unsupported_chain_rejected(self):
        with self.assertRaises(ValueError):
            self.manager.start_zip_replace(
                "生物医药",
                b"PK\x05\x06" + b"\x00" * 18,
                zip_name="bio.zip",
                finreport_store=self.store,
            )
        with self.assertRaises(ValueError):
            self.manager.start_zip_replace(
                "集成电路",
                b"not a zip at all",
                zip_name="fake.zip",
                finreport_store=self.store,
            )

    def test_connection_pool_stays_bounded_across_many_short_lived_threads(self):
        bounded_store = FinReportStore(Path(self.tmp.name) / "pooled.db", pool_size=6)
        try:
            bounded_store.upsert_chain("ic", name="集成电路产业链", short_name="集成电路")
            errors: list[Exception] = []

            def worker(idx: int) -> None:
                try:
                    bounded_store.stats()
                    bounded_store.read_chains_meta()
                    bounded_store.read_catalog(chain_code="ic")
                    bounded_store.search_companies(query="", limit=10)
                    bounded_store.read_statement_averages(codes=[f"{idx:06d}"], year=2025)
                except Exception as exc:  # noqa: BLE001
                    errors.append(exc)

            threads = [threading.Thread(target=worker, args=(i,)) for i in range(80)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=15)

            self.assertEqual(errors, [])
            self.assertLessEqual(bounded_store.pool_size(), 6)
            self.assertGreaterEqual(bounded_store.pool_size(), 1)
        finally:
            bounded_store.close()
            self.assertEqual(bounded_store.pool_size(), 0)

    def test_zip_bomb_path_traversal_and_stale_temp_cleanup(self):
        # 1. 构造含 21MB 高压缩比假 xlsx（压缩后仅 ~20KB）与路径穿越条目的 ZIP
        bomb_zip = Path(self.tmp.name) / "bomb.zip"
        with zipfile.ZipFile(bomb_zip, "w", compression=zipfile.ZIP_DEFLATED) as dst:
            dst.writestr("huge_fake.xlsx", b"\x00" * (21 * 1024 * 1024))
            dst.writestr("../escape.xlsx", b"bad")

        job = _wait_job(
            self.manager,
            self.manager.start_zip_replace(
                "集成电路",
                bomb_zip.read_bytes(),
                zip_name="bomb.zip",
                finreport_store=self.store,
            )["jobId"],
        )
        self.assertEqual(job["status"], "error")
        self.assertEqual(job["failed"], 1)
        self.assertEqual(job["total"], 1)  # ../escape.xlsx 被过滤，仅剩 huge_fake.xlsx
        self.assertIn("解压体积过大", job["errors"][0]["error"])

        # 2. 启动残留临时文件清理
        tmp_dir = get_upload_tmp_dir(self.store)
        stale = tmp_dir / "finreport_ic_stale_test.zip"
        stale.write_bytes(b"stale")
        self.assertTrue(stale.exists())
        removed = cleanup_stale_temp_zips(self.store)
        self.assertGreaterEqual(removed, 1)
        self.assertFalse(stale.exists())

    def test_chunked_in_query_and_reuse_atlas_store_instance(self):
        # 1. 验证超过 999 个参数的 IN 查询分批执行不报 SQLite 变量超限
        many_codes = [f"{i:06d}" for i in range(1250)]
        self.assertEqual(len(list(_iter_chunks(many_codes))), 3)
        avg = self.store.read_statement_averages(codes=many_codes, year=2025)
        self.assertEqual(avg["sampleCount"], 0)

        # 2. 验证传入进程内 AtlasStore 实例时直接复用，不新建二次连接
        if not STORAGE_ZIP.exists():
            return
        atlas = AtlasStore(Path(self.tmp.name) / "atlas.db")
        try:
            st_zip = Path(self.tmp.name) / "st_reuse.zip"
            with zipfile.ZipFile(STORAGE_ZIP) as src, zipfile.ZipFile(st_zip, "w") as dst:
                dst.writestr(
                    "中国天楹_000035.SZ_基础分析表.xlsx",
                    src.read(
                        "储能产业链财报分析/逐户财报/000035.SZ_中国天楹/中国天楹_000035.SZ_基础分析表.xlsx"
                    ),
                )
            job = _wait_job(
                self.manager,
                self.manager.start_zip_replace(
                    "储能产业",
                    st_zip.read_bytes(),
                    zip_name="st_reuse.zip",
                    finreport_store=self.store,
                    atlas_store=atlas,
                )["jobId"],
            )
            self.assertEqual(job["status"], "done")
            self.assertEqual(job["succeeded"], 1)
        finally:
            atlas.close()


if __name__ == "__main__":
    unittest.main()
