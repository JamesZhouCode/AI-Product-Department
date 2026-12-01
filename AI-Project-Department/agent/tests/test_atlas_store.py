"""AtlasStore 存储层单测：按文件覆盖、合并读取、原件取回、产业组删除。"""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path

from atlas_store import AtlasStore, normalize_group, relation_key


def make_payload(company_id, name="甲公司", relation=None, detail_text="简介A"):
    data = {
        "schemaVersion": 3,
        "industry": "储能产业",
        "companies": [
            {
                "id": company_id,
                "name": name,
                "chain": "电池与核心部件",
                "location": {"lng": 120.1, "lat": 30.2},
            }
        ],
        "relations": [relation] if relation else [],
    }
    details = {company_id: {"companyProfile": detail_text}}
    return {"data": data, "details": details}


class NormalizeGroupTest(unittest.TestCase):
    def test_aligns_with_frontend_compact_key(self):
        self.assertEqual(normalize_group("Storage"), "storage")
        # 中文标签/别名统一收敛到组 id（否则前端传「储能产业链」、读「storage」两边对不上）
        self.assertEqual(normalize_group("电力装备（含储能）"), "power")
        self.assertEqual(normalize_group("储能产业链"), "storage")
        self.assertEqual(normalize_group("储能产业"), "storage")
        self.assertEqual(normalize_group("算力产业链"), "compute")
        self.assertEqual(normalize_group(" ES "), "es")


class RelationKeyTest(unittest.TestCase):
    def test_same_pair_merges(self):
        a = {"from": "A", "to": "B", "relationType": "供应", "sourceTable": "客户表"}
        b = {"from": "A", "to": "B", "relationType": "供应", "sourceTable": "客户表", "amount": 5}
        self.assertEqual(relation_key(a), relation_key(b))

    def test_different_direction_kept_apart(self):
        a = {"from": "A", "to": "B", "relationType": "供应"}
        b = {"from": "B", "to": "A", "relationType": "供应"}
        self.assertNotEqual(relation_key(a), relation_key(b))


class AtlasStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = AtlasStore(Path(self.tmp.name) / "atlas.db")

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_upload_and_read_merged(self):
        self.store.upsert_file(
            "storage", "企业信息表.xlsx", "企业信息表", b"XLSX-BYTES", make_payload("es-1")
        )
        merged = self.store.read_merged("storage")
        self.assertIsNotNone(merged)
        self.assertEqual(merged["industryId"], "storage")
        self.assertEqual(merged["fileName"], "企业信息表.xlsx")
        self.assertEqual(len(merged["data"]["companies"]), 1)
        self.assertEqual(merged["data"]["companies"][0]["id"], "es-1")
        self.assertEqual(merged["details"]["es-1"]["companyProfile"], "简介A")
        self.assertEqual(merged["files"][0]["companyCount"], 1)

    def test_same_name_overwrites_whole_file(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"old", make_payload("es-1", "旧名"))
        self.store.upsert_file("storage", "a.xlsx", "", b"new", make_payload("es-2", "新名"))
        merged = self.store.read_merged("storage")
        ids = [company["id"] for company in merged["data"]["companies"]]
        self.assertEqual(ids, ["es-2"], "同名文件应整包覆盖，不残留旧企业")
        self.assertEqual(len(merged["files"]), 1)

    def test_different_names_coexist_and_later_upload_wins(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1", "甲"))
        self.store.upsert_file("storage", "b.xlsx", "", b"b", make_payload("es-1", "甲-新"))
        merged = self.store.read_merged("storage")
        self.assertEqual(len(merged["files"]), 2)
        self.assertEqual(merged["data"]["companies"][0]["name"], "甲-新")
        self.assertEqual(merged["fileName"], "a.xlsx + b.xlsx")

    def test_merge_order_follows_uploaded_at(self):
        self.store.upsert_file("storage", "old.xlsx", "", b"o", make_payload("es-1", "旧"))
        # 手工把旧行时间回拨，保证先后关系稳定（同一秒内 id 升序兜底）。
        with self.store._lock:
            self.store._conn.execute(
                "UPDATE atlas_files SET uploaded_at=? WHERE file_name=?", ("2020-01-01T00:00:00+00:00", "old.xlsx")
            )
            self.store._conn.commit()
        self.store.upsert_file("storage", "new.xlsx", "", b"n", make_payload("es-1", "新"))
        merged = self.store.read_merged("storage")
        self.assertEqual(merged["data"]["companies"][0]["name"], "新")

    def test_relation_merge_later_wins(self):
        first = make_payload("es-1", relation={"from": "A", "to": "B", "relationType": "供应", "amount": 1})
        second = make_payload("es-1", relation={"from": "A", "to": "B", "relationType": "供应", "amount": 9})
        self.store.upsert_file("storage", "a.xlsx", "", b"a", first)
        self.store.upsert_file("storage", "b.xlsx", "", b"b", second)
        merged = self.store.read_merged("storage")
        self.assertEqual(len(merged["data"]["relations"]), 1)
        self.assertEqual(merged["data"]["relations"][0]["amount"], 9)

    def test_details_merge_later_wins(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1", detail_text="旧简介"))
        self.store.upsert_file("storage", "b.xlsx", "", b"b", make_payload("es-1", detail_text="新简介"))
        merged = self.store.read_merged("storage")
        self.assertEqual(merged["details"]["es-1"]["companyProfile"], "新简介")

    def test_groups_are_isolated(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1"))
        self.store.upsert_file("compute", "a.xlsx", "", b"c", make_payload("cp-1"))
        self.assertEqual(len(self.store.read_merged("storage")["data"]["companies"]), 1)
        self.assertEqual(len(self.store.read_merged("compute")["data"]["companies"]), 1)
        self.assertIsNone(self.store.read_merged("biomed"))

    def test_label_and_group_id_share_same_bucket(self):
        # 前端历史上会把「储能产业链」当 industry 传进来，写入后必须能按 storage 读到。
        self.store.upsert_file("储能产业链", "a.xlsx", "", b"a", make_payload("es-1"))
        merged = self.store.read_merged("storage")
        self.assertIsNotNone(merged)
        self.assertEqual(len(merged["data"]["companies"]), 1)
        self.assertEqual(self.store.list_files("storage")[0]["fileName"], "a.xlsx")

    def test_merged_keeps_flat_meta_and_recomputes_counts(self):
        payload = make_payload("es-1")
        payload["data"]["industry"] = "储能产业"
        payload["data"]["counts"] = {"totalCompanies": 1}
        self.store.upsert_file("storage", "a.xlsx", "", b"a", payload)
        merged = self.store.read_merged("storage")
        self.assertEqual(merged["data"]["industry"], "储能产业")
        self.assertEqual(merged["data"]["counts"]["totalCompanies"], 1)
        self.assertEqual(merged["data"]["counts"]["listed"], 0)

    def test_relation_only_file_keeps_relations(self):
        relation_payload = {
            "data": {
                "schemaVersion": 3,
                "companies": [],
                "relations": [{"from": "A", "to": "B", "relationType": "客户"}],
                "counts": {"totalCompanies": 0},
            },
            "details": {},
        }
        self.store.upsert_file("storage", "关系表.xlsx", "关系表", b"r", relation_payload)
        merged = self.store.read_merged("storage")
        self.assertEqual(len(merged["data"]["relations"]), 1)
        self.assertEqual(merged["data"]["counts"]["totalCompanies"], 0)
        self.assertTrue(merged["data"]["warnings"])

    def test_content_roundtrip(self):
        self.store.upsert_file("storage", "原件.xlsx", "", b"\x50\x4b\x03\x04data", make_payload("es-1"))
        name, content = self.store.read_file_content(1)
        self.assertEqual(name, "原件.xlsx")
        self.assertEqual(content, b"\x50\x4b\x03\x04data")

    def test_delete_last_file_leaves_cleared_empty_state(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1"))
        self.assertTrue(self.store.delete_file(1))
        self.assertFalse(self.store.delete_file(1))
        merged = self.store.read_merged("storage")
        # 删光后不是 None（None 表示「从未上传」，前端会回落到内置分片），
        # 而是明确的空数据 + cleared 标记。
        self.assertIsNotNone(merged)
        self.assertTrue(merged["cleared"])
        self.assertEqual(merged["data"]["companies"], [])
        self.assertEqual(merged["data"]["relations"], [])
        self.assertEqual(merged["files"], [])

    def test_delete_company_file_clears_companies_but_keeps_relations(self):
        self.store.upsert_file("storage", "企业信息表.xlsx", "企业信息表", b"a", make_payload("es-1"))
        relation_payload = {
            "data": {
                "schemaVersion": 3,
                "companies": [],
                "relations": [
                    {"from": "甲公司", "to": "乙公司", "relationType": "供应", "sourceTable": "客户表"}
                ],
            },
            "details": {},
        }
        self.store.upsert_file("storage", "关系表.xlsx", "关系表", b"b", relation_payload)
        self.assertEqual(len(self.store.read_merged("storage")["data"]["companies"]), 1)

        self.store.delete_file(1)  # 删掉企业信息表
        merged = self.store.read_merged("storage")
        self.assertEqual(merged["data"]["companies"], [], "企业信息表删除后企业应全部清空")
        self.assertEqual(merged["details"], {}, "被删文件的企业详情也应清空")
        self.assertFalse(merged["cleared"], "还有关系表在，属上传数据源而非已清空")
        self.assertEqual(len(merged["files"]), 1)
        self.assertIn("没有企业信息表", merged["data"]["warnings"][0])

    def test_delete_relation_file_keeps_companies(self):
        self.store.upsert_file("storage", "企业信息表.xlsx", "企业信息表", b"a", make_payload("es-1"))
        relation_payload = {
            "data": {
                "schemaVersion": 3,
                "companies": [],
                "relations": [
                    {"from": "甲公司", "to": "乙公司", "relationType": "供应", "sourceTable": "客户表"}
                ],
            },
            "details": {},
        }
        self.store.upsert_file("storage", "关系表.xlsx", "关系表", b"b", relation_payload)
        self.store.delete_file(2)  # 删掉关系表
        merged = self.store.read_merged("storage")
        self.assertEqual(merged["data"]["relations"], [], "关系表删除后供销/股东关系应清空")
        self.assertEqual(len(merged["data"]["companies"]), 1, "企业信息不受影响")

    def test_reupload_after_clear_drops_cleared_flag(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1"))
        self.store.delete_file(1)
        self.assertTrue(self.store.read_merged("storage")["cleared"])
        self.store.upsert_file("storage", "a.xlsx", "", b"a2", make_payload("es-2"))
        merged = self.store.read_merged("storage")
        self.assertFalse(merged["cleared"])
        self.assertEqual([c["id"] for c in merged["data"]["companies"]], ["es-2"])

    def test_delete_group_returns_to_default(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1"))
        self.store.delete_file(1)
        self.assertIsNotNone(self.store.read_merged("storage"))
        self.assertEqual(self.store.delete_group("storage"), 0)
        # 恢复默认数据后应回到 None，让前端用内置静态分片。
        self.assertIsNone(self.store.read_merged("storage"))

    def test_delete_group(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", make_payload("es-1"))
        self.store.upsert_file("storage", "b.xlsx", "", b"b", make_payload("es-2"))
        self.assertEqual(self.store.delete_group("storage"), 2)
        self.assertIsNone(self.store.read_merged("storage"))

    def test_write_payload_updates_existing_file(self):
        self.store.upsert_file("storage", "a.xlsx", "", b"a", None)
        self.assertTrue(self.store.write_payload(1, make_payload("es-9")))
        merged = self.store.read_merged("storage")
        self.assertEqual(merged["data"]["companies"][0]["id"], "es-9")
        self.assertFalse(self.store.write_payload(99, make_payload("es-9")))

    def test_capital_events_merge_and_attach_to_companies(self):
        events = {
            "data": {
                "companies": [],
                "relations": [],
                "capitalEvents": [
                    {
                        "name": "甲公司",
                        "creditCode": "91310000AAAA1111X",
                        "type": "IPO",
                        "acceptedAt": "2026-05-15",
                        "amount": "27.8",
                    },
                    {
                        "name": "甲公司",
                        "creditCode": "91310000AAAA1111X",
                        "type": "再融资",
                        "acceptedAt": "2026-09-15",
                        "amount": "3",
                    },
                    {
                        "name": "链外公司",
                        "creditCode": "91310000CCCC3333Z",
                        "type": "再融资",
                        "acceptedAt": "2026-04-07",
                        "amount": "5",
                    },
                ],
            },
            "details": {},
        }
        company = make_payload("cp-1", "甲公司")
        company["data"]["companies"][0]["creditCode"] = "91310000AAAA1111X"
        self.store.upsert_file("storage", "企业信息表.xlsx", "企业信息表", b"a", company)
        self.store.upsert_file("storage", "资本市场波动.xlsx", "资本市场波动表", b"b", events)

        merged = self.store.read_merged("storage")
        data = merged["data"]
        self.assertEqual(len(data["capitalEvents"]), 3)
        self.assertEqual(data["counts"]["capitalEventCount"], 3)
        target = [c for c in data["companies"] if c["name"] == "甲公司"][0]
        self.assertEqual([e["type"] for e in target["capitalEvents"]], ["再融资", "IPO"])
        self.assertEqual(
            merged["files"][-1]["capitalCount"], 3, "文件清单要带资本事件数"
        )

    def test_project_events_merge_and_attach_to_companies(self):
        events = {
            "data": {
                "companies": [],
                "relations": [],
                "projectEvents": [
                    {
                        "name": "甲公司",
                        "creditCode": "91310000AAAA1111X",
                        "type": "国家级",
                        "projectName": "压缩空气储能示范项目",
                        "startedAt": "2024-01-17",
                        "note": "示范",
                    },
                    {
                        "name": "甲公司",
                        "creditCode": "",
                        "type": "省级",
                        "projectName": "储能调峰项目",
                        "startedAt": "2025-06-30",
                        "note": "",
                    },
                    {
                        "name": "链外公司",
                        "creditCode": "91310000CCCC3333Z",
                        "type": "专项项目",
                        "projectName": "链外储能项目",
                        "startedAt": "2024-05-01",
                        "note": "",
                    },
                ],
            },
            "details": {},
        }
        company = make_payload("cp-1", "甲公司")
        company["data"]["companies"][0]["creditCode"] = "91310000AAAA1111X"
        self.store.upsert_file("storage", "企业信息表.xlsx", "企业信息表", b"a", company)
        self.store.upsert_file("storage", "项目信息表.xlsx", "项目信息表", b"b", events)

        merged = self.store.read_merged("storage")
        data = merged["data"]
        self.assertEqual(len(data["projectEvents"]), 3)
        self.assertEqual(data["counts"]["projectEventCount"], 3)
        self.assertEqual(data["counts"]["projectCompanyCount"], 2)
        target = [c for c in data["companies"] if c["name"] == "甲公司"][0]
        # 无信用代码、只有工商全称的项目也要挂上，并按开始时间倒序。
        self.assertEqual(
            [e["projectName"] for e in target["projectEvents"]],
            ["储能调峰项目", "压缩空气储能示范项目"],
        )
        self.assertEqual(
            merged["files"][-1]["projectCount"], 3, "文件清单要带项目事件数"
        )

    def test_marketing_records_merge_and_attach_to_companies(self):
        marketing = {
            "data": {
                "companies": [],
                "relations": [],
                "marketingRecords": [
                    {
                        "name": "甲公司",
                        "creditCode": "91310000AAAA1111X",
                        "marketed": True,
                        "account": True,
                        "deposit": True,
                        "depositLevel": "C",
                        "loan": False,
                        "loanLevel": "",
                        "fee": True,
                        "feeLevel": "D",
                    },
                    {
                        "name": "链外公司",
                        "creditCode": "91310000CCCC3333Z",
                        "marketed": True,
                        "account": False,
                        "deposit": False,
                        "loan": False,
                        "fee": False,
                    },
                ],
            },
            "details": {},
        }
        company = make_payload("cp-1", "甲公司")
        company["data"]["companies"][0]["creditCode"] = "91310000AAAA1111X"
        second = make_payload("cp-2", "乙公司")
        second["data"]["companies"][0]["creditCode"] = "91310000BBBB2222Y"
        self.store.upsert_file("storage", "企业信息表.xlsx", "企业信息表", b"a", company)
        self.store.upsert_file("storage", "企业信息表2.xlsx", "企业信息表", b"b", second)
        self.store.upsert_file("storage", "企业营销信息表.xlsx", "企业营销信息表", b"c", marketing)

        merged = self.store.read_merged("storage")
        data = merged["data"]
        self.assertEqual(len(data["marketingRecords"]), 2)
        self.assertEqual(data["counts"]["marketingRecordCount"], 2)
        self.assertEqual(data["counts"]["marketingCompanyCount"], 1)
        target = [c for c in data["companies"] if c["name"] == "甲公司"][0]
        self.assertEqual(target["marketing"]["status"], "fee", "中收为最高档")
        self.assertEqual(
            target["marketing"]["statuses"], ["fee", "deposit", "account", "marketing"]
        )
        self.assertEqual(target["marketing"]["depositLevel"], "C")
        self.assertEqual(target["marketing"]["feeLevel"], "D")
        other = [c for c in data["companies"] if c["name"] == "乙公司"][0]
        self.assertNotIn("marketing", other, "表里没有的企业不挂营销状态")
        self.assertEqual(
            merged["files"][-1]["marketingCount"], 2, "文件清单要带营销记录数"
        )

    def test_payload_json_stays_valid_after_roundtrip(self):
        payload = make_payload("es-1")
        self.store.upsert_file("storage", "a.xlsx", "", b"a", payload)
        with self.store._lock:
            row = self.store._conn.execute(
                "SELECT payload_json FROM atlas_files WHERE id=1"
            ).fetchone()
        self.assertEqual(json.loads(row["payload_json"]), payload)


if __name__ == "__main__":
    unittest.main()
