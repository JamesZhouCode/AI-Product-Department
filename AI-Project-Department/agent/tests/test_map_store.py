import json
import tempfile
import unittest
from pathlib import Path

from map_store import MapStore, slim_company, slim_relation


class FakeAtlasStore:
    """最小 AtlasStore 替身：只提供 MapStore 用到的元数据与合并读取。"""

    def __init__(self, merged):
        self.merged = merged
        self.revision = 1

    def group_meta(self, group):
        if self.merged is None:
            return None
        return {
            "version": 3,
            "industryId": group,
            "files": [{"id": 1, "uploadedAt": "2026-01-01T00:00:00+00:00", "size": 100}],
            "cleared": False,
            "uploadedAt": "2026-01-01T00:00:00+00:00",
        }

    def read_merged(self, group, trim=False):
        return self.merged


def sample_merged():
    return {
        "version": 3,
        "industryId": "storage",
        "data": {
            "schemaVersion": 3,
            "industry": "储能产业",
            "counts": {"totalCompanies": 2},
            "levels": [{"label": "上游"}],
            "companies": [
                {
                    "id": "cp-1",
                    "name": "上海甲公司",
                    "tags": ["上市企业"],
                    "location": {"lng": 121.47, "lat": 31.23},
                    "companyProfile": "完整简介" * 20,
                    "biddingEvents": [{"title": "b1"}, {"title": "b2"}],
                    "topShareholders": [{"name": "股东 A"}],
                },
                {
                    "id": "cp-2",
                    "name": "北京乙公司",
                    "location": {"lng": 116.4, "lat": 39.9},
                    "companyProfile": "第二家简介",
                    "biddingEvents": [],
                },
                {
                    "id": "cp-3",
                    "name": "无坐标公司",
                    "location": None,
                },
            ],
            "relations": [
                {"id": "rel-1", "from": "上海甲公司", "to": "北京乙公司", "relationType": "客户", "amount": "500"},
                {"from": "北京乙公司", "to": "上海甲公司", "relationType": "供应商", "amount": "300"},
            ],
        },
    }


class MapStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.temp.name) / "map.db")
        self.atlas = FakeAtlasStore(sample_merged())
        self.store = MapStore(self.atlas, self.db_path)

    def tearDown(self):
        self.store.close()
        self.temp.cleanup()

    def test_points_are_slim_and_include_all_companies(self):
        payload, signature = self.store.points("storage")
        self.assertTrue(signature)
        data = payload["data"]
        self.assertEqual(data["industry"], "储能产业")
        self.assertEqual(len(data["companies"]), 3)
        first = data["companies"][0]
        self.assertEqual(first["biddingCount"], 2)
        self.assertNotIn("companyProfile", first)
        self.assertNotIn("biddingEvents", first)
        self.assertNotIn("topShareholders", first)
        # 顶层大事件列表不进首屏点位（关系走精简关系）。
        self.assertNotIn("biddingEvents", data)
        self.assertEqual(len(data["relations"]), 2)
        rel = data["relations"][0]
        self.assertEqual(set(rel), {"id", "from", "to", "relationType"})
        # 缺 id 的关系补稳定 id，便于完整关系按 id 覆盖。
        self.assertTrue(data["relations"][1]["id"])

    def test_details_query_by_bbox_returns_full_records_and_relations(self):
        self.store.points("storage")
        result = self.store.details("storage", (120.0, 30.0, 122.5, 32.0), zoom=8)
        self.assertEqual(result["companyCount"], 1)
        company = result["companies"][0]
        self.assertEqual(company["id"], "cp-1")
        self.assertIn("companyProfile", company)
        self.assertEqual(len(result["relations"]), 2)
        self.assertTrue(all("amount" in rel for rel in result["relations"]))

        north = self.store.details("storage", (115.0, 38.0, 118.0, 41.0), zoom=8)
        self.assertEqual([item["id"] for item in north["companies"]], ["cp-2"])

    def test_company_detail_by_id_or_name(self):
        self.store.points("storage")
        by_id = self.store.company_detail("storage", company_id="cp-1")
        self.assertEqual(by_id["company"]["name"], "上海甲公司")
        self.assertEqual(len(by_id["relations"]), 2)
        by_name = self.store.company_detail("storage", name="北京乙公司")
        self.assertEqual(len(by_name["relations"]), 2)
        missing = self.store.company_detail("storage", name="不存在的公司")
        self.assertIsNone(missing["company"])

    def test_never_uploaded_returns_none(self):
        self.atlas.merged = None
        self.store.close()
        self.store = MapStore(self.atlas, self.db_path)
        self.assertEqual(self.store.points("storage"), (None, None))
        self.assertIsNone(self.store.details("storage", (120, 30, 122, 32)))

    def test_rebuilds_when_data_revision_changes(self):
        self.store.points("storage")
        self.atlas.merged["data"]["companies"][0]["companyProfile"] = "更新后的简介"
        self.atlas.revision = 2
        result = self.store.details("storage", (120.0, 30.0, 122.5, 32.0))
        self.assertEqual(result["companies"][0]["companyProfile"], "更新后的简介")

    def test_helper_functions(self):
        slim = slim_company({"id": "cp-1", "name": "甲", "companyProfile": "x", "biddingEvents": [1]})
        self.assertEqual(slim["biddingCount"], 1)
        self.assertNotIn("companyProfile", slim)
        rel = slim_relation({"id": "r", "from": "甲", "to": "乙", "relationType": "客户", "amount": "1"})
        self.assertEqual(set(rel), {"id", "from", "to", "relationType"})


if __name__ == "__main__":
    unittest.main()
