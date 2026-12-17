"""表四的同名明细必须从工作簿到复核、落库、回读都保持独立。"""
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from finreport_parser import parse_basic_workbook
from finreport_review import ReviewConflict, ReviewRequired
from finreport_store import FinReportStore


def workbook(*, supplement=False):
    book = Workbook()
    book.remove(book.active)
    for label, field, amount in [
        ("资产负债表", "总资产", 90),
        ("利润表", "营业收入", 77),
        ("现金流量表", "经营活动现金净流量", 1),
    ]:
        sheet = book.create_sheet("基础报表-" + label)
        sheet["B3"], sheet["B4"] = "合并报表", "2025年"
        sheet["A5"], sheet["B5"] = field, amount
    sheet = book.create_sheet("营业收入构成")
    # 空白、显式零和不同年度缺项都不能改变原行对应关系。
    sheet.append(["按业务分类", "营业收入", None, None, "收入占比", "营业成本"])
    sheet.append([None, "2023年", "2024年", "2025年", "2025年", "2025年"])
    sheet.append(["其他", None, 2, 76.61, 0.995, 70])
    sheet.append(["甲", 3, 4, 0.06, 0.001, 0])
    sheet.append(["其他", 1, None, 0.33, 0.004, 0.42])
    sheet.append(["合计", 4, 6, 77])
    sheet.append(["按业务分类", "毛利", "毛利率", "毛利贡献占比"])
    sheet.append([None, "2025年", "2025年", "2025年"])
    sheet.append(["其他", 6.61, 0.0863, 1.005])
    sheet.append(["甲", 0.06, 1, 0.009])
    sheet.append(["其他", -0.09, -0.2727, -0.014])
    if supplement:
        sheet.append(["2025 年分项补充披露（不重复加总）"])
        sheet.append(["甲", "收入（亿元）", None, 123])
        sheet.append(["另一维度", "收入（亿元）", None, 88])
    stream = io.BytesIO()
    book.save(stream)
    book.close()
    return parse_basic_workbook(stream.getvalue())


def product(amount, seq, period="2025"):
    return {"period_code": period, "product_name": "其他", "product_seq": seq,
            "revenue": amount, "display_order": seq - 1}


class RevenueTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "test.db"
        self.store = FinReportStore(self.path)
        self.addCleanup(self.store.close)

    def upload(self, rows, amount=77, **kw):
        return self.store.save_parsed_workbook(
            {"rev_prod_rows": rows, "is": {("2025", "consolidated"): {"revenue": amount}}},
            company_meta={"stock_code": "300919", "full_name": "测试股份", "short_name": "测试"},
            chain_memberships=[], file_name="test.xlsx", **kw,
        )

    def test_blocks_keep_each_occurrence_and_its_own_metrics(self):
        rows = workbook()["rev_prod_rows"]
        others = [r for r in rows if r["period_code"] == "2025" and r["product_name"] == "其他"]
        fields = ("revenue", "revenue_share", "cost", "gross_profit", "gross_margin", "gross_profit_share")
        self.assertEqual([tuple(r[f] for f in fields) for r in others], [
            (76.61, 0.995, 70, 6.61, 0.0863, 1.005), (0.33, 0.004, 0.42, -0.09, -0.2727, -0.014),
        ])
        self.upload(rows)
        detail = self.store.read_company_detail("300919")
        self.assertEqual([r["l"] for r in detail["revProd"]], ["其他", "甲", "其他"])
        first, middle, last = detail["revProd"]
        self.assertEqual((first["r"][:2], last["r"][:2]), ([None, 2], [1, None]))
        self.assertEqual(middle["c"][3], 0)
        self.assertEqual((first["productSeq"], last["productSeq"]), (1, 2))

    def test_supplement_is_neither_a_replace_nor_an_additional_product(self):
        self.assertEqual(workbook(supplement=True)["rev_prod_rows"], workbook()["rev_prod_rows"])

    def test_storage_replay_consolidated_checks_and_half_year(self):
        rows = [product(76.61, 1), product(0.33, 2), product(1, 2, "2026H1")]
        result = self.upload(rows, 76.94)
        self.store.upsert_income_statement(result["companyId"], "2026H1", "consolidated", {"revenue": 1})
        for _ in range(2):
            detail = self.store.read_company_detail("300919")
            self.assertEqual([p["r"][3] for p in detail["revProd"]], [76.61, 0.33])
            self.assertEqual(detail["halfYear"]["revProd"][0]["productSeq"], 2)
            checks = self.store.read_reconciliation("300919", period_code="2025")["checks"]
            self.assertEqual(next(c for c in checks if c["check_code"] == "is_rev_sum")["status"], "pass")
            self.assertEqual(detail["reconciliation"]["productDiffs"], [])
            self.assertEqual(self.upload(rows, 76.94)["versionCount"], 0)

    def test_detail_reports_only_actual_product_differences(self):
        self.upload([product(0.33, 1)], 76.94)
        detail = self.store.read_company_detail("300919")
        self.assertEqual(detail["reconciliation"].get("productDiffs"), [
            {"period": "2025", "code": "is_rev_sum", "diff": 76.61},
        ])

    def test_direct_replacement_numbers_legacy_inputs_and_refreshes_checks(self):
        cid = self.upload([product(0.33, 1)], 76.94)["companyId"]
        self.store.replace_revenue_composition(cid, [
            {"period_code": "2025", "product_name": " 其他 ", "revenue": 76.61},
            {"period_code": "2025", "product_name": "其他", "revenue": 0.33},
        ])
        detail = self.store.read_company_detail("300919")
        self.assertEqual([(r["productSeq"], r["r"][3]) for r in detail["revProd"]], [(1, 76.61), (2, 0.33)])
        self.assertEqual(detail["reconciliation"]["productDiffs"], [])

    def test_invalid_or_mixed_sequence_rolls_back_the_entire_replacement(self):
        cid = self.upload([product(77, 1)])["companyId"]
        for seq in (1, 0, -1):
            with self.subTest(seq=seq):
                with self.assertRaises(ValueError):
                    self.store.replace_revenue_composition(cid, [product(70, 1), product(7, seq)])
                items = self.store.read_company_detail("300919")["revProd"]
                self.assertEqual([r["r"][3] for r in items], [77])

    def test_review_token_expires_if_only_the_first_duplicate_changes(self):
        cid = self.upload([product(70, 1), product(7, 2)])["companyId"]
        replacement = [product(71, 1), product(7, 2)]
        with self.assertRaises(ReviewRequired) as pending:
            self.upload(replacement)
        self.store.replace_revenue_composition(cid, [product(72, 1), product(7, 2)])
        with self.assertRaises(ReviewConflict):
            self.upload(replacement, review_token=pending.exception.review["token"])
        self.assertEqual([r["r"][3] for r in self.store.read_company_detail("300919")["revProd"]], [72, 7])

    def test_review_does_not_lose_first_row_change_and_restore_preserves_both(self):
        self.upload([product(70, 1), product(7, 2)])
        replacement = [product(71, 1), product(7, 2)]
        with self.assertRaises(ReviewRequired) as pending:
            self.upload(replacement)
        review = pending.exception.review
        changes = review["companies"][0]["changes"]
        self.assertEqual([(c["old"], c["new"]) for c in changes], [(70, 71)])
        self.assertIn("1", changes[0]["field"])
        updated = self.upload(replacement, review_token=review["token"])
        self.assertEqual([r["r"][3] for r in self.store.read_company_detail("300919")["revProd"]], [71, 7])
        self.store.restore_report_version(updated["batchId"])
        detail = self.store.read_company_detail("300919")
        self.assertEqual([r["r"][3] for r in detail["revProd"]], [70, 7])
        self.assertEqual(detail["reconciliation"]["productDiffs"], [])

    def test_existing_v4_rows_survive_upgrade_and_can_be_completed(self):
        self.upload([{**product(0.33, 1), "cost": 0.42}], 76.94)
        self.store.close()
        # 用 v4 的唯一约束重建一张已有数据的旧表。
        with sqlite3.connect(self.path) as db:
            db.execute("ALTER TABLE fr_revenue_composition RENAME TO source_rows")
            cols = [r[1] for r in db.execute("PRAGMA table_info(source_rows)") if r[1] != "product_seq"]
            db.execute("CREATE TABLE fr_revenue_composition AS SELECT " + ",".join(cols) + " FROM source_rows")
            db.execute("CREATE UNIQUE INDEX legacy ON fr_revenue_composition(company_id,period_code,dim_type,product_name)")
            db.execute("DROP TABLE source_rows")
            db.execute("DELETE FROM fr_schema_migrations WHERE version > 4")
            db.execute("PRAGMA user_version = 4")
        db.close()
        self.store = FinReportStore(self.path)
        self.addCleanup(self.store.close)
        self.assertEqual(self.store.schema_version(), 5)
        self.assertEqual(self.store.read_company_detail("300919")["revProd"][0]["r"][3], 0.33)
        rows = [product(76.61, 1), {**product(0.33, 2), "cost": 0.42}]
        with self.assertRaises(ReviewRequired) as pending:
            self.upload(rows, 76.94)
        self.assertEqual(pending.exception.review["counts"], {
            "added": 1, "changed": 0, "protected": 0, "removed": 0, "precision": 0,
        })
        self.upload(rows, 76.94, review_token=pending.exception.review["token"])
        items = self.store.read_company_detail("300919")["revProd"]
        self.assertEqual([(r["r"][3], r["c"][3]) for r in items], [(76.61, None), (0.33, 0.42)])
        self.assertEqual(self.store._conn().execute("PRAGMA foreign_key_check").fetchall(), [])
