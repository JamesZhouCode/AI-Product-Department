import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from report_store import ReportStore


class ReportStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = ReportStore(os.path.join(self.tmp.name, "report.db"))

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def _parsed(self, title="测试行业报告"):
        return {
            "meta": {"title": title, "pages": 2},
            "parts": [
                {
                    "key": "part1",
                    "no": "第一篇",
                    "name": "整体分析",
                    "title": "第一篇 整体分析",
                    "chapters": [
                        {
                            "key": "p1-c1",
                            "title": "一、行业研究综述",
                            "blocks": [],
                            "sections": [],
                        }
                    ],
                }
            ],
        }

    def test_add_list_latest_and_pdf(self):
        pdf = b"%PDF-1.4\nfake"
        saved = self.store.add_report("storage", "储能行业_行研报告.pdf", "测试行业报告", 2, self._parsed(), pdf)
        self.assertTrue(saved["id"])
        self.assertEqual(saved["industry"], "storage")
        self.assertEqual(saved["fileSize"], len(pdf))

        rows = self.store.list_reports("storage")
        self.assertEqual(len(rows), 1)
        self.assertNotIn("parsed", rows[0])
        self.assertEqual(self.store.list_reports("compute"), [])

        latest = self.store.latest_report("storage")
        self.assertEqual(latest["fileName"], "储能行业_行研报告.pdf")
        self.assertEqual(latest["parsed"]["meta"]["pages"], 2)

        content, name = self.store.get_pdf(saved["id"])
        self.assertEqual(content, pdf)
        self.assertEqual(name, "储能行业_行研报告.pdf")

        self.assertTrue(self.store.delete_report(saved["id"]))
        self.assertIsNone(self.store.latest_report("storage"))
        self.assertFalse(self.store.delete_report(saved["id"]))

    def test_latest_is_newest_upload(self):
        self.store.add_report("storage", "a.pdf", "旧报告", 1, self._parsed("旧报告"), b"%PDF-1.4 a")
        self.store.add_report("storage", "b.pdf", "新报告", 1, self._parsed("新报告"), b"%PDF-1.4 b")
        latest = self.store.latest_report("storage")
        self.assertEqual(latest["title"], "新报告")
        self.assertEqual(len(self.store.list_reports("storage")), 2)
        self.assertEqual(self.store.stats()["total"], 2)


if __name__ == "__main__":
    unittest.main()
