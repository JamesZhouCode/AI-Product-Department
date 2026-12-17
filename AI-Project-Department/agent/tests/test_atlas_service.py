"""HTTP 服务端到端单测：起真实端口，走上传 → 覆盖 → 合并读取 → 删除全流程。"""

from __future__ import annotations

import io
import json
import tempfile
import threading
import unittest
import urllib.request
import zipfile
from pathlib import Path

import service as service_module
from atlas_store import AtlasStore
from upload_history import UploadHistoryStore


def make_payload(company_id, name="甲公司"):
    return {
        "data": {
            "schemaVersion": 3,
            "industry": "储能产业",
            "companies": [{"id": company_id, "name": name, "chain": "电池与核心部件"}],
            "relations": [{"from": "甲公司", "to": "乙公司", "relationType": "供应"}],
        },
        "details": {company_id: {"companyProfile": "简介"}},
    }


class AtlasServiceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        db_path = Path(cls.tmp.name) / "atlas.db"
        cls.store = AtlasStore(db_path)
        cls.upload_history = UploadHistoryStore(Path(cls.tmp.name) / "upload_history.db")
        service_module.AtlasServiceHandler.store = cls.store
        service_module.AtlasServiceHandler.upload_history = cls.upload_history
        # 用临时端口起真实服务，端到端验证。
        cls.server = service_module.ThreadingHTTPServer(("127.0.0.1", 0), service_module.AtlasServiceHandler)
        cls.server.daemon_threads = True
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.upload_history.close()
        service_module.AtlasServiceHandler.upload_history = None
        cls.store.close()
        cls.tmp.cleanup()

    # ---- 请求小工具 -------------------------------------------------------

    def request(self, method, path, body=None, headers=None):
        request = urllib.request.Request(self.base + path, method=method, data=body)
        for key, value in (headers or {}).items():
            request.add_header(key, value)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as failure:
            return failure.code, failure.read()

    def json_request(self, method, path, payload=None, headers=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        merged = {"Content-Type": "application/json; charset=utf-8"}
        merged.update(headers or {})
        status, raw = self.request(method, path, body, merged)
        return status, json.loads(raw.decode("utf-8"))

    # ---- 用例 -------------------------------------------------------------

    def test_health_lists_industries(self):
        status, payload = self.json_request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "ok")
        codes = {item["code"] for item in payload["industries"]}
        self.assertIn("storage", codes)
        self.assertIn("compute", codes)

    def test_upload_payload_read_delete_flow(self):
        # 1. 上传原件
        status, payload = self.json_request(
            "PUT",
            "/api/atlas/file?industry=storage&name=%E4%BC%81%E4%B8%9A%E4%BF%A1%E6%81%AF%E8%A1%A8.xlsx&kind=%E4%BC%81%E4%B8%9A%E4%BF%A1%E6%81%AF%E8%A1%A8",
            None,
            {"Content-Type": "application/octet-stream"},
        )
        # PUT 无 body：json_request payload=None 时 body 为 None
        self.assertEqual(status, 200)
        file_id = payload["fileId"]
        self.assertTrue(file_id >= 1)

        # 2. 写解析数据
        status, payload = self.json_request(
            "POST", f"/api/atlas/file/{file_id}/data", make_payload("es-1")
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["saved"])

        # 3. 合并读取
        status, merged = self.json_request("GET", "/api/atlas/data?industry=storage")
        self.assertEqual(status, 200)
        self.assertEqual(len(merged["data"]["companies"]), 1)
        self.assertEqual(merged["details"]["es-1"]["companyProfile"], "简介")
        self.assertEqual(merged["files"][0]["companyCount"], 1)

        # 4. 文件清单
        status, files = self.json_request("GET", "/api/atlas/files?industry=storage")
        self.assertEqual(status, 200)
        self.assertEqual(files["files"][0]["fileName"], "企业信息表.xlsx")

        # 5. 下载原件
        status, raw = self.request("GET", f"/api/atlas/file/{file_id}/content")
        self.assertEqual(status, 200)
        self.assertEqual(raw, b"")

        # 6. 删除：删光后应返回空数据（cleared），而不是 data=None
        status, payload = self.json_request("DELETE", f"/api/atlas/file/{file_id}")
        self.assertEqual(status, 200)
        self.assertTrue(payload["cleared"])
        self.assertEqual(payload["remainingFiles"], 0)
        status, merged = self.json_request("GET", "/api/atlas/data?industry=storage")
        self.assertEqual(status, 200)
        self.assertTrue(merged["cleared"])
        self.assertEqual(merged["data"]["companies"], [])
        self.assertEqual(merged["data"]["relations"], [])

    def test_delete_one_of_two_files_keeps_other(self):
        # 企业信息表 + 关系表；删企业信息表后关系表仍在，但企业清空。
        _, company_file = self.json_request(
            "PUT", "/api/atlas/file?industry=power&name=company.xlsx", None,
            {"Content-Type": "application/octet-stream"},
        )
        self.json_request("PUT", "/api/atlas/file?industry=power&name=relation.xlsx", None,
                          {"Content-Type": "application/octet-stream"})
        _, files = self.json_request("GET", "/api/atlas/files?industry=power")
        relation_id = [f["id"] for f in files["files"] if f["fileName"] == "relation.xlsx"][0]
        self.json_request(
            "POST", f"/api/atlas/file/{company_file['fileId']}/data", make_payload("pw-1")
        )
        self.json_request(
            "POST",
            f"/api/atlas/file/{relation_id}/data",
            {
                "data": {
                    "schemaVersion": 3,
                    "companies": [],
                    "relations": [{"from": "A", "to": "B", "relationType": "供应"}],
                },
                "details": {},
            },
        )
        status, payload = self.json_request("DELETE", f"/api/atlas/file/{company_file['fileId']}")
        self.assertEqual(status, 200)
        self.assertEqual(payload["remainingFiles"], 1)
        self.assertEqual(payload["companyCount"], 0)
        self.assertFalse(payload["cleared"])
        _, merged = self.json_request("GET", "/api/atlas/data?industry=power")
        self.assertEqual(merged["data"]["companies"], [])
        self.assertEqual(len(merged["data"]["relations"]), 1)

    def test_same_name_overwrite_via_http(self):
        status, first = self.json_request(
            "PUT",
            "/api/atlas/file?industry=compute&name=a.xlsx",
            None,
            {"Content-Type": "application/octet-stream"},
        )
        self.json_request("POST", f"/api/atlas/file/{first['fileId']}/data", make_payload("cp-1", "旧"))
        status, second = self.json_request(
            "PUT",
            "/api/atlas/file?industry=compute&name=a.xlsx",
            None,
            {"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(second["fileId"] > 0, True)
        self.assertNotEqual(
            second["fileId"], first["fileId"], "AUTOINCREMENT 下同名覆盖会产生新行 id，属预期"
        )
        self.json_request("POST", f"/api/atlas/file/{second['fileId']}/data", make_payload("cp-2", "新"))
        _, merged = self.json_request("GET", "/api/atlas/data?industry=compute")
        ids = [company["id"] for company in merged["data"]["companies"]]
        self.assertEqual(ids, ["cp-2"])

    def test_delete_group_via_http(self):
        self.json_request("PUT", "/api/atlas/file?industry=biomed&name=g1.xlsx", None, {"Content-Type": "application/octet-stream"})
        self.json_request("PUT", "/api/atlas/file?industry=biomed&name=g2.xlsx", None, {"Content-Type": "application/octet-stream"})
        status, payload = self.json_request("DELETE", "/api/atlas/group?industry=biomed")
        self.assertEqual(status, 200)
        self.assertEqual(payload["deleted"], 2)
        self.assertFalse(payload["restorable"], "删除是永久的，不该再提恢复")
        # 删除数据包后前台应拿到明确的空数据（cleared），而不是回落到内置分片。
        _, merged = self.json_request("GET", "/api/atlas/data?industry=biomed")
        self.assertTrue(merged["cleared"])
        self.assertEqual(merged["data"]["companies"], [])

    def test_delete_group_revert_returns_to_builtin(self):
        self.json_request("PUT", "/api/atlas/file?industry=biomed&name=g1.xlsx", None, {"Content-Type": "application/octet-stream"})
        status, payload = self.json_request("DELETE", "/api/atlas/group?industry=biomed&revert=1")
        self.assertEqual(status, 200)
        self.assertTrue(payload["reverted"])
        _, merged = self.json_request("GET", "/api/atlas/data?industry=biomed")
        self.assertIsNone(merged["data"], "revert=1 应回到「从未上传」，前端用内置数据")

    def test_trash_routes_are_gone(self):
        status, _ = self.json_request("GET", "/api/atlas/trash?industry=storage")
        self.assertEqual(status, 404)

    def test_zip_replace_via_http(self):
        """整包替换：旧文件全部清掉，新包落库后可写入解析结果。"""
        first = self.json_request(
            "PUT", "/api/atlas/file?industry=compute&name=old1.xlsx", None, {"Content-Type": "application/octet-stream"}
        )[1]
        self.json_request("PUT", "/api/atlas/file?industry=compute&name=old2.xlsx", None, {"Content-Type": "application/octet-stream"})
        buffer = io.BytesIO()
        archive = zipfile.ZipFile(buffer, "w")
        archive.writestr("包/企业信息表.xlsx", b"x")
        archive.writestr("包/企业关系.xlsx", b"y")
        archive.close()
        body = buffer.getvalue()
        status, raw = self.request(
            "PUT",
            "/api/atlas/zip?industry=compute&name=%E7%AE%97%E5%8A%9B_%E5%BB%BA%E9%93%BE.zip&tables=10",
            body,
            {"Content-Type": "application/octet-stream"},
        )
        payload = json.loads(raw.decode("utf-8"))
        self.assertEqual(status, 200)
        self.assertGreaterEqual(payload["replacedFiles"], 2, "旧包文件应被整包清掉")
        self.assertEqual(payload["memberCount"], 2)
        self.assertNotEqual(payload["fileId"], first["fileId"])
        self.json_request("POST", f"/api/atlas/file/{payload['fileId']}/data", make_payload("cp-9", "新企业"))
        _, merged = self.json_request("GET", "/api/atlas/data?industry=compute")
        self.assertEqual([c["id"] for c in merged["data"]["companies"]], ["cp-9"])
        _, files = self.json_request("GET", "/api/atlas/files?industry=compute")
        self.assertEqual([f["fileName"] for f in files["files"]], ["算力_建链.zip"])
        _, history = self.json_request("GET", "/api/upload-history")
        self.assertTrue(
            any(item["type"] == "产业图谱数据" and item["uploadedAt"] for item in history["items"])
        )

    def test_upload_history_lists_recorded_types(self):
        self.upload_history.record("政策库", "2026-12-17T04:00:00+00:00")
        status, payload = self.json_request("GET", "/api/upload-history")
        self.assertEqual(status, 200)
        latest = payload["items"][0]
        self.assertEqual(latest["type"], "政策库")
        self.assertEqual(latest["uploadedAt"], "2026-12-17T04:00:00+00:00")

    def test_zip_replace_rejects_non_zip(self):
        status, payload = self.json_request(
            "PUT",
            "/api/atlas/zip?industry=compute&name=bad.zip",
            None,
            {"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(status, 400)
        self.assertIn("ZIP", payload["error"])

    def test_unknown_path_returns_404(self):
        status, payload = self.json_request("GET", "/api/nothing")
        self.assertEqual(status, 404)
        self.assertIn("error", payload)

    def test_missing_params_return_400(self):
        status, payload = self.json_request("GET", "/api/atlas/data")
        self.assertEqual(status, 400)
        status, payload = self.json_request("PUT", "/api/atlas/file", None, {"Content-Type": "application/octet-stream"})
        self.assertEqual(status, 400)

    def test_cors_headers_on_all_responses(self):
        # 正常 JSON、404、以及 OPTIONS 预检响应都要带允许跨域的响应头。
        for method, path in [("GET", "/api/health"), ("GET", "/api/unknown")]:
            request = urllib.request.Request(self.base + path, method=method)
            try:
                with urllib.request.urlopen(request, timeout=10) as response:
                    header = response.headers.get("Access-Control-Allow-Origin")
            except urllib.error.HTTPError as failure:
                header = failure.headers.get("Access-Control-Allow-Origin")
            self.assertEqual(header, "*", f"{method} {path} 缺少 Access-Control-Allow-Origin")
        request = urllib.request.Request(
            self.base + "/api/atlas/data?industry=storage&trim=1",
            method="OPTIONS",
            headers={
                "Origin": "http://example.com",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "X-Atlas-Token",
            },
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), "*")
            self.assertIn("GET", response.headers.get("Access-Control-Allow-Methods", ""))
            self.assertEqual(response.headers.get("Access-Control-Allow-Headers"), "X-Atlas-Token")

    def test_payload_validation(self):
        _, uploaded = self.json_request(
            "PUT", "/api/atlas/file?industry=ai&name=b.xlsx", None, {"Content-Type": "application/octet-stream"}
        )
        status, payload = self.json_request("POST", f"/api/atlas/file/{uploaded['fileId']}/data", {"nope": 1})
        self.assertEqual(status, 400)
        status, _ = self.request(
            "POST",
            f"/api/atlas/file/{uploaded['fileId']}/data",
            b"not-json",
            {"Content-Type": "application/json"},
        )
        self.assertEqual(status, 400)

    def test_payload_gzip_upload_is_decompressed(self):
        # 大解析结果前端会 gzip 压缩上传（Content-Encoding: gzip），服务端按魔数透明解压。
        import gzip

        status, uploaded = self.json_request(
            "PUT",
            "/api/atlas/file?industry=integrated-circuit&name=gzip-payload.xlsx&kind=test",
            None,
            {"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(status, 200)
        raw = json.dumps(make_payload("cp-gz", "压缩企业"), ensure_ascii=False).encode("utf-8")
        status, payload = self.request(
            "POST",
            f"/api/atlas/file/{uploaded['fileId']}/data",
            gzip.compress(raw),
            {"Content-Type": "application/json; charset=utf-8", "Content-Encoding": "gzip"},
        )
        self.assertEqual(status, 200)
        body = json.loads(payload.decode("utf-8"))
        self.assertTrue(body["saved"])
        status, merged = self.json_request("GET", "/api/atlas/data?industry=integrated-circuit")
        self.assertEqual(status, 200)
        names = [item["name"] for item in merged["data"]["companies"]]
        self.assertIn("压缩企业", names)


if __name__ == "__main__":
    unittest.main()
