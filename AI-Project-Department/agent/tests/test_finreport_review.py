"""共享财报写入、确认与恢复。所有文件及库均在测试中生成。"""
from __future__ import annotations

import io
import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from unittest.mock import patch

import service
from atlas_store import AtlasStore
from finreport_review import ReviewConflict, ReviewRequired
from finreport_store import FinReportStore
from finreport_zip_importer import FinReportZipImportManager


def item(value, *, cost=2.0, products=None, code="600517"):
    name = "企业" + code
    return {
        "company_meta": {"stock_code": code, "short_name": name, "full_name": name},
        "parsed": {
            "bs": {("2025", "consolidated"): {"total_assets": 50}},
            "is": {("2025", "consolidated"): {"revenue": value, "cost_of_revenue": cost}},
            "cf": {("2025", "parent"): {"cash_for_taxes": cost}},
            "rev_prod_rows": products or [],
        },
    }


class ReviewStoreTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.db"
        self.store = FinReportStore(self.path)
        self.addCleanup(self.store.close)

    def value(self, chain):
        return self.store.read_catalog(chain_code=chain)["companies"][0]["kpi"]["rev25"]

    def preview(self, chain, data):
        with self.assertRaises(ReviewRequired) as ctx:
            self.store.replace_chain_workbooks(chain, data)
        return ctx.exception.review

    def test_identical_reuses_financial_rows_and_zero_is_a_change(self):
        s = self.store
        s.replace_chain_workbooks("compute", [item(100)])
        s.replace_chain_workbooks("storage", [item(100)])
        self.assertEqual(s._conn().execute("SELECT batch_id FROM fr_income_statement").fetchone()[0], 1)
        data = [item(0, cost=None)]
        review = self.preview("storage", data)
        self.assertEqual(review["chains"], ["compute", "storage"])
        self.assertEqual(review["counts"]["protected"], 2)
        self.assertEqual(review["counts"]["changed"], 1)
        self.assertEqual(self.value("compute"), 100)
        self.assertEqual(self.value("storage"), 100)
        self.assertEqual(s._conn().execute("SELECT COUNT(*) FROM fr_import_batch").fetchone()[0], 2)
        res = s.replace_chain_workbooks("storage", data, review_token=review["token"])
        self.assertEqual(res["versionCount"], 1)
        self.assertEqual(self.value("compute"), 0)
        self.assertEqual(self.value("storage"), 0)
        self.assertEqual(s._conn().execute("SELECT cost_of_revenue FROM fr_income_statement").fetchone()[0], 2)
        self.assertEqual(s._conn().execute("SELECT cash_for_taxes FROM fr_cash_flow").fetchone()[0], 2)
        s.close()
        s = FinReportStore(self.path)
        self.addCleanup(s.close)
        self.assertEqual(s.read_chain_admin_summary("compute")["versions"][0]["batchId"], res["batchId"])
        s.restore_report_version(res["batchId"])
        for chain in ("compute", "storage"):
            self.assertEqual(s.read_catalog(chain_code=chain)["companies"][0]["kpi"]["rev25"], 100)
        self.assertEqual(s._conn().execute("SELECT batch_id FROM fr_income_statement").fetchone()[0], 1)
        self.assertEqual(s._conn().execute("PRAGMA foreign_key_check").fetchall(), [])
        with self.assertRaises(ReviewConflict):
            s.restore_report_version(res["batchId"])

    def test_stale_confirmation_and_rollback_never_overwrite_newer_values(self):
        s = self.store
        s.replace_chain_workbooks("compute", [item(10)])
        preview = self.preview("storage", [item(20)])
        self.assertFalse(s.read_catalog(chain_code="storage")["companies"])
        with self.assertRaises(ReviewConflict):
            s.replace_chain_workbooks("storage", [item(21)], review_token=preview["token"])
        result = s.replace_chain_workbooks("storage", [item(20)], review_token=preview["token"])
        future = self.preview("compute", [item(40)])
        later = self.preview("storage", [item(30)])
        s.replace_chain_workbooks("storage", [item(30)], review_token=later["token"])
        with self.assertRaises(ReviewConflict):
            s.replace_chain_workbooks("compute", [item(40)], review_token=future["token"])
        with self.assertRaises(ReviewConflict):
            s.restore_report_version(result["batchId"])
        self.assertEqual(self.value("compute"), 30)

    def test_product_removal_requires_second_ack_and_missing_period_is_preserved(self):
        def prod(name, rev, period="2025"):
            return {"product_name": name, "revenue": rev, "period_code": period}
        s = self.store
        initial = item(50, products=[prod("甲", 20), prod("乙", 30), prod("乙", 19, "2024")])
        s.replace_chain_workbooks("compute", [initial])
        data = [item(50, products=[prod("甲", None), prod("丙", 30)])]
        review = self.preview("storage", data)
        self.assertEqual(review["counts"]["removed"], 1)
        self.assertEqual(review["counts"]["protected"], 1)
        with self.assertRaises(ReviewRequired):
            s.replace_chain_workbooks("storage", data, review_token=review["token"])
        res = s.replace_chain_workbooks("storage", data, review_token=review["token"], allow_product_removals=True)

        def rows():
            return {tuple(x) for x in s._conn().execute(
                "SELECT period_code, product_name, revenue FROM fr_revenue_composition"
            )}
        self.assertEqual(rows(), {("2025", "甲", 20), ("2025", "丙", 30), ("2024", "乙", 19)})
        s.restore_report_version(res["batchId"])
        self.assertIn(("2025", "乙", 30), rows())
        self.assertNotIn(("2025", "丙", 30), rows())

    def test_batch_cancellation_and_restore_scope(self):
        s = self.store
        s.replace_chain_workbooks("compute", [item(10), item(5, code="600089")])
        data = [item(11), item(6, code="600089"), item(7, code="600518")]
        r = self.preview("storage", data)
        self.assertEqual(s.stats()["companies"], 2)
        self.assertEqual(len(r["companies"]), 2)
        res = s.replace_chain_workbooks("storage", data, review_token=r["token"])
        self.assertEqual(s.restore_report_version(res["batchId"])["restored"], 2)
        self.assertEqual([c["kpi"]["rev25"] for c in s.read_catalog(chain_code="storage")["companies"]], [10, 7, 5])
        self.assertEqual(len(s.read_catalog(chain_code="compute")["companies"]), 2)

    def test_supplement_only_adds_absent_dimensions_and_periods(self):
        s = self.store
        row = {"product_name": "甲", "period_code": "2025", "revenue": 10}
        s.replace_chain_workbooks("compute", [item(10, products=[row])])
        cid = s.resolve_company_id("600517")
        add = [dict(row, revenue=11), dict(row, period_code="2024", display_order=None)]
        self.assertEqual(s.supplement_revenue_periods(cid, add, [row]), (1, 1))
        self.assertEqual(s.supplement_revenue_periods(cid, add, [row]), (0, 0))
        values = s._conn().execute(
            "SELECT dim_type,period_code,revenue FROM fr_revenue_composition ORDER BY dim_type,period_code"
        ).fetchall()
        self.assertEqual([tuple(r) for r in values],
                         [("product", "2024", 10), ("product", "2025", 10), ("region", "2025", 10)])

    def test_equal_count_replacement_still_requires_company_consent(self):
        s = self.store
        s.replace_chain_workbooks("ic", [item(10), item(50, code="600089")])
        replacement = [item(10), item(70, code="600518")]
        review = self.preview("ic", replacement)
        self.assertEqual(review["companies"], [])
        self.assertEqual(review["unlinked"], ["企业600089"])
        self.assertIsNone(s.read_company_detail("600518"))
        with self.assertRaises(ReviewRequired):
            s.replace_chain_workbooks("ic", replacement, review_token=review["token"],
                                      allow_product_removals=True)
        self.assertEqual(s.read_company_detail("600089")["kpi"]["rev25"], 50)
        self.assertEqual(s._conn().execute("SELECT COUNT(*) FROM fr_import_batch").fetchone()[0], 1)
        result = s.replace_chain_workbooks("ic", replacement, review_token=review["token"],
                                           allow_company_removals=True)
        self.assertEqual(result["removedOrphans"], 1)
        self.assertIsNone(s.read_company_detail("600089"))
        self.assertEqual(s.read_company_detail("600518")["kpi"]["rev25"], 70)

    def test_zip_identity_conflict_rolls_back_new_members_and_metadata(self):
        s = self.store
        first = item(10)
        first["company_meta"].update(full_name="甲（上海）股份有限公司", credit_code="credit-A")
        s.replace_chain_workbooks("ic", [first])
        for changes in [
            {"stock_code": "600518"}, {"credit_code": "credit-B"},
            {"full_name": "乙股份有限公司"}, {"stock_code": "600518", "credit_code": None},
            {"full_name": "乙股份有限公司", "stock_code": "600518"},
        ]:
            with self.subTest(changes=changes):
                incoming = item(10)
                incoming["company_meta"] = {**first["company_meta"], **changes}
                with self.assertRaisesRegex(ValueError, "冲突"):
                    s.replace_chain_workbooks("compute", [item(20, code="600089"), incoming])
                self.assertIsNone(s.read_company_detail("600089"))
                self.assertEqual(self.value("ic"), 10)
                self.assertEqual(s._conn().execute("SELECT COUNT(*) FROM fr_import_batch").fetchone()[0], 1)

    def test_zip_verified_shared_update_does_not_relabel_company(self):
        s = self.store
        first = item(10)
        first["company_meta"].update(full_name="甲（上海）股份有限公司", credit_code="credit-A")
        s.replace_chain_workbooks("ic", [first])
        same = item(20)
        same["company_meta"].update(full_name="甲(上海)股份有限公司", short_name="其他链的简称")
        review = self.preview("compute", [same])
        s.replace_chain_workbooks("compute", [same], review_token=review["token"])
        self.assertEqual((self.value("ic"), self.value("compute")), (20, 20))
        saved = s._conn().execute("SELECT full_name,short_name,credit_code FROM fr_company").fetchone()
        self.assertEqual(tuple(saved), ("甲（上海）股份有限公司", "企业600517", "credit-A"))

    def test_zip_rechecks_identity_after_preview_and_cannot_merge_two_owners(self):
        s = self.store
        s.replace_chain_workbooks("ic", [item(10), item(20, code="600518")])
        changed = [item(30)]
        review = self.preview("compute", changed)
        # 另一笔业务在等待审批时更名，旧预览不能把主档或报表改回去。
        s.upsert_company(stock_code="600517", full_name="新全称", short_name="新简称")
        with self.assertRaisesRegex(ValueError, "冲突"):
            s.replace_chain_workbooks("compute", changed, review_token=review["token"])
        conflict = item(50)
        conflict["company_meta"]["full_name"] = "企业600518"
        with self.assertRaisesRegex(ValueError, "冲突"):
            s.replace_chain_workbooks("compute", [conflict])
        self.assertEqual(s.read_company_detail("600517")["full"], "新全称")
        self.assertEqual(s.read_company_detail("600517")["kpi"]["rev25"], 10)
        self.assertEqual(s.read_company_detail("600518")["kpi"]["rev25"], 20)
        self.assertEqual(s.read_catalog(chain_code="compute")["companies"], [])

    def test_zip_unknown_code_is_not_a_rename_and_old_master_is_preserved(self):
        s = self.store

        def report(code, name):
            entry = item(10, code=code)
            entry["company_meta"].update(full_name=name, short_name=name)
            return entry

        name = "上海华岭集成电路技术股份有限公司"
        cid = s.upsert_company(stock_code="430139", full_name=name, short_name="华岭股份")
        s.replace_chain_workbooks("ic", [report("430139", name)])
        s.replace_chain_workbooks("compute", [report("920139", name)])
        self.assertEqual(s.resolve_company_id("430139"), cid)
        self.assertEqual(s.read_catalog(chain_code="compute")["companies"][0]["id"], "430139")
        with self.assertRaisesRegex(ValueError, "冲突"):
            s.replace_chain_workbooks("storage", [report("920138", name)])
        self.assertEqual(s._conn().execute("SELECT COUNT(*) FROM fr_company").fetchone()[0], 1)

    def test_removed_company_data_or_memberships_change_invalidates_confirmation(self):
        s = self.store
        original = [item(10), item(50, code="600089")]
        s.replace_chain_workbooks("ic", original)
        s.replace_chain_workbooks("compute", [original[1]])
        # 复核时只解绑，审批前另一条链解除归属，不能沿用旧确认删除整户。
        update = [item(11)]
        preview = self.preview("ic", update)
        s.clear_chain_finreports("compute")
        after_unlink = self.preview("ic", update)
        self.assertNotEqual(preview["token"], after_unlink["token"])
        with self.assertRaises(ReviewConflict):
            s.replace_chain_workbooks("ic", update, review_token=preview["token"],
                                      allow_company_removals=True)
        s.upsert_income_statement(s.resolve_company_id("600089"), "2025", "consolidated", {"revenue": 53})
        self.assertNotEqual(after_unlink["token"], self.preview("ic", update)["token"])
        with self.assertRaises(ReviewConflict):
            s.replace_chain_workbooks("ic", update, review_token=after_unlink["token"],
                                      allow_company_removals=True)
        self.assertEqual(s.read_company_detail("600517")["kpi"]["rev25"], 10)
        self.assertEqual(s.read_company_detail("600089")["kpi"]["rev25"], 53)

    def test_reject_previous_batch_after_an_intervening_change_to_one_member(self):
        s = self.store
        s.replace_chain_workbooks("ic", [item(10), item(50, code="600089")])
        data = [item(11), item(51, code="600089")]
        review = self.preview("compute", data)
        result = s.replace_chain_workbooks("compute", data, review_token=review["token"])
        s.upsert_income_statement(s.resolve_company_id("600089"), "2025", "consolidated", {"revenue": 53})
        with self.assertRaises(ReviewConflict):
            s.restore_report_version(result["batchId"])
        self.assertEqual(s.read_company_detail("600517")["kpi"]["rev25"], 11)
        self.assertEqual(s.read_company_detail("600089")["kpi"]["rev25"], 53)

    def test_precision_never_masks_sign_or_zero(self):
        s = self.store
        s.replace_chain_workbooks("compute", [item(10)])
        x = s.replace_chain_workbooks("compute", [item(10.0000000001)])
        self.assertEqual(x["reviewCounts"]["precision"], 1)
        self.assertEqual(s._conn().execute("SELECT revenue FROM fr_income_statement").fetchone()[0], 10)
        for amount in (1e-11, 0, -1e-11, 1e-11):
            data = [item(amount)]
            r = self.preview("compute", data)
            self.assertEqual(r["counts"]["changed"], 1)
            s.replace_chain_workbooks("compute", data, review_token=r["token"])


def workbook(amount, code="600517", *, rename_income=False):
    import openpyxl
    b = openpyxl.Workbook()
    b.remove(b.active)
    for name, field, value in [("资产负债表", "总资产", 90), ("利润表", "营业收入", amount),
                               ("现金流量表", "经营活动现金净流量", 1)]:
        sheet = b.create_sheet("基础报表-" + name)
        sheet["A1"] = f"示例{code}股份有限公司（{code}.SH）"
        sheet["B3"], sheet["B4"] = "合并报表", "2025年"
        sheet["A5"], sheet["B5"] = field, value if amount is not None else None
    if rename_income:
        b["基础报表-利润表"].title = "利润表"
    data = io.BytesIO()
    b.save(data)
    b.close()
    return data.getvalue()


class ReviewHTTPTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name)

        class Handler(service.AtlasServiceHandler):
            store = AtlasStore(path / "atlas.db")
            finreport_store = FinReportStore(path / "finreport.db")
            finreport_importer = FinReportZipImportManager()

            def log_message(self, *args):
                pass

        self.store = Handler.finreport_store
        self.manager = Handler.finreport_importer
        self.addCleanup(self.store.close)
        self.addCleanup(Handler.store.close)
        server = service.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.base = f"http://127.0.0.1:{server.server_port}/api/finreport/"
        threading.Thread(target=server.serve_forever, args=(.03,), daemon=True).start()

    def api(self, path, method="GET", body=None, **headers):
        if isinstance(body, dict):
            body = json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, method=method, data=body,
                                     headers={"X-Atlas-Token": service.TOKEN or "", **headers})
        try:
            with urllib.request.urlopen(req, timeout=8) as res:
                return res.status, json.load(res)
        except urllib.error.HTTPError as err:
            return err.code, json.load(err)

    def poll(self, job):
        deadline = time.monotonic() + 10
        while job["status"] == "running":
            self.assertLess(time.monotonic(), deadline)
            time.sleep(.03)
            _, job = self.api("import/jobs/" + job["jobId"])
        return job

    def upload(self, chain, amount, broken=False):
        files = {"report.xlsx": workbook(amount)}
        if broken:
            files["broken.xlsx"] = b"bad"
        return self.upload_files(chain, files)

    def upload_files(self, chain, files):
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w") as z:
            for name, content in files.items():
                z.writestr(name, content)
        status, job = self.api("import/zip?name=test.zip&chain="+chain, "POST", out.getvalue())
        self.assertEqual(status, 202)
        return self.poll(job)

    def decide(self, job, choice, chain="storage", **options):
        return self.api("import/review", "POST", {"jobId": job["jobId"], "action": choice,
                                                 "token": job["review"]["token"], "chain": chain, **options})

    def financial_state(self):
        tables = ("fr_company", "fr_company_chain", "fr_balance_sheet", "fr_income_statement",
                  "fr_cash_flow", "fr_revenue_composition", "fr_company_period_kpi", "fr_import_batch")
        conn = self.store._conn()
        return {table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table}")] for table in tables}

    def test_mixed_zip_rejects_bad_report_without_touching_either_company(self):
        a, b = workbook(119), workbook(54, "688008")
        self.assertEqual(self.upload_files("ic", {"a.xlsx": a, "b.xlsx": b})["status"], "done")
        before = self.financial_state()
        for kind, content in [
            ("文件损坏", b"broken"),
            ("主表为空", workbook(None, "688008")),
            ("重复企业", a),
            ("缺少利润表", workbook(54, "688008", rename_income=True)),
        ]:
            with self.subTest(kind=kind):
                job = self.upload_files("ic", {"a.xlsx": a, "b.xlsx": content})
                self.assertEqual(job["status"], "error", job)
                self.assertEqual((job["failed"], job["skipped"]), (1, 0))
                self.assertEqual(job["errors"][0]["file"], "b.xlsx")
                if kind == "文件损坏":
                    self.assertIn("Excel", job["errors"][0]["error"])
                if kind == "缺少利润表":
                    self.assertIn("基础报表-利润表", job["errors"][0]["error"])
                self.assertEqual(self.api("companies/688008")[0], 200)
                self.assertEqual(self.financial_state(), before)

    def test_removal_only_previews_both_outcomes_and_writes_only_after_consent(self):
        keep = {"keep.xlsx": workbook(10)}
        shared = {"shared.xlsx": workbook(80, "600089")}
        initial = {**keep, **shared, "single.xlsx": workbook(54, "688008")}
        self.assertEqual(self.upload_files("ic", initial)["status"], "done")
        self.assertEqual(self.upload_files("compute", shared)["status"], "done")
        before = self.financial_state()
        job = self.upload_files("ic", keep)
        self.assertEqual(job["status"], "review", job)
        self.assertFalse(job["review"]["companies"])
        self.assertEqual({r["code"]: (r["remainingChains"], r["willDelete"])
                          for r in job["review"]["companyRemovals"]},
                         {"600089": (["compute"], False), "688008": ([], True)})
        self.assertEqual(self.financial_state(), before)
        self.assertEqual(self.decide(job, "cancel", "ic")[0], 200)
        self.assertEqual(self.financial_state(), before)
        expired = self.upload_files("ic", keep)
        self.manager._expire(expired["jobId"])
        self.assertEqual(self.decide(expired, "confirm", "ic", allowCompanyRemovals=True)[0], 409)
        self.assertEqual(self.financial_state(), before)
        job = self.upload_files("ic", keep)
        for value in (False, "true", 1):
            self.assertEqual(self.decide(job, "confirm", "ic", allowCompanyRemovals=value)[0], 400)
        self.assertEqual(self.financial_state(), before)
        status, started = self.decide(job, "confirm", "ic", allowCompanyRemovals=True)
        self.assertEqual(status, 202)
        final = self.poll(started)
        self.assertEqual(final["status"], "done", final)
        self.assertEqual((final["result"]["unlinked"], final["result"]["removedOrphans"]), (2, 1))
        self.assertEqual(self.api("companies/688008")[0], 404)
        self.assertEqual(self.api("companies/600089")[1]["kpi"]["rev25"], 80)
        self.assertEqual(self.store.read_chain_admin_summary("ic")["companyCount"], 1)
        self.assertEqual(self.store.read_chain_admin_summary("compute")["companyCount"], 1)
        self.assertEqual(self.decide(job, "confirm", "ic", allowCompanyRemovals=True)[0], 409)

    def test_ordinary_field_confirmation_cannot_authorize_company_deletion(self):
        self.upload_files("storage", {"keep.xlsx": workbook(10), "other.xlsx": workbook(54, "688008")})
        before = self.financial_state()
        job = self.upload("storage", 11)
        self.assertEqual(job["status"], "review")
        self.assertEqual(self.decide(job, "confirm", allowProductRemovals=True)[0], 400)
        self.assertEqual(self.financial_state(), before)
        self.assertEqual(self.decide(job, "cancel")[0], 200)

    def test_pending_removal_survives_cleanup_of_completed_jobs(self):
        self.upload_files("storage", {"keep.xlsx": workbook(10), "other.xlsx": workbook(54, "688008")})
        pending = self.upload("storage", 10)
        self.assertEqual(pending["status"], "review")
        # 其他链导入触发历史任务清理时，本链的复核不能被当作已完成任务删除。
        with patch("finreport_zip_importer.MAX_RETAINED_JOBS", 1):
            self.assertEqual(self.upload("compute", 10)["status"], "done")
        status, current = self.api("import/jobs/" + pending["jobId"])
        self.assertEqual(status, 200)
        self.assertEqual(current["status"], "review")
        self.assertEqual(self.decide(current, "cancel")[0], 200)
        self.assertEqual(self.api("companies/688008")[0], 200)

    def test_zip_cancel_confirm_restore_and_replay(self):
        self.assertEqual(self.upload("compute", 119)["status"], "done")
        job = self.upload("storage", 82)
        self.assertEqual(job["status"], "review")
        self.assertEqual(self.api("admin/summary?chain=storage")[1]["pendingJobId"], job["jobId"])
        self.assertIsNone(self.api("admin/summary?chain=compute")[1]["pendingJobId"])
        self.assertEqual(self.decide(job, "confirm", chain="ic")[0], 409)
        self.assertEqual(self.decide(job, "cancel")[1]["status"], "cancelled")
        self.assertEqual(self.decide(job, "confirm")[0], 409)
        self.assertEqual(self.store.read_company_detail("600517")["kpi"]["rev25"], 119)
        job = self.upload("storage", 82)
        status, started = self.decide(job, "confirm")
        self.assertEqual(status, 202)
        completed = self.poll(started)
        self.assertEqual(completed["status"], "done")
        self.assertEqual(self.decide(job, "confirm")[0], 409)
        self.assertEqual(self.store.read_catalog(chain_code="compute")["companies"][0]["kpi"]["rev25"], 82)
        batch = completed["result"]["batchId"]
        self.assertEqual(self.api("admin/restore", "POST", {"batchId": batch})[0], 400)
        payload = {"batchId": batch, "confirm": True}
        self.assertEqual(self.api("admin/restore", "POST", payload)[0], 200)
        self.assertEqual(self.api("admin/restore", "POST", payload)[0], 409)
        self.assertEqual(self.store.read_catalog(chain_code="storage")["companies"][0]["kpi"]["rev25"], 119)

    def test_expired_and_partial_zip_do_not_write(self):
        self.upload("compute", 119)
        job = self.upload("storage", 82)
        self.manager._expire(job["jobId"])
        self.assertEqual(self.decide(job, "confirm")[0], 409)
        self.assertEqual(self.upload("compute", 82, broken=True)["status"], "error")
        self.assertEqual(self.store.read_company_detail("600517")["kpi"]["rev25"], 119)

    def test_single_409_requires_same_workbook_and_current_version(self):
        self.upload("compute", 119)
        path = "workbook?stockCode=600517&chain=storage&segment=test"
        raw = workbook(82)
        self.assertEqual(self.api(path.replace("600517", "600518"), "PUT", raw)[0], 400)
        status, pending = self.api(path, "PUT", raw)
        self.assertEqual(status, 409)
        self.assertEqual(self.store.read_chain_admin_summary("storage")["companyCount"], 0)
        self.assertFalse(self.store._conn().execute("SELECT 1 FROM fr_chain WHERE chain_code='storage'").fetchone())
        token = pending["review"]["token"]
        headers = {"X-Finreport-Review": token}
        self.assertEqual(self.api(path, "PUT", workbook(30), **headers)[0], 409)
        self.assertEqual(self.api(path, "PUT", raw, **headers)[0], 200)
        self.assertEqual(self.api(path, "PUT", raw, **headers)[0], 409)
        self.assertEqual(self.store.read_catalog(chain_code="compute")["companies"][0]["kpi"]["rev25"], 82)
