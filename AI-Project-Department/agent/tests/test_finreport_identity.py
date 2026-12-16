"""财报证券代码与企业主键的端到端边界。所有写操作使用临时库。"""

import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import service
from finreport_atlas_sync import _extract_stock_code
from finreport_parser import parse_basic_workbook
from finreport_store import FinReportStore
from tests.test_finreport_zip_importer import _statement


class IdentityTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.store = s = FinReportStore(self.dir / "finreport.db")
        self.addCleanup(s.close)
        for chain in ("ic", "storage"):
            s.upsert_chain(chain, name=chain, short_name=chain)
        # 集成电路企业的主键 1 和储能企业的证券代码 000001 发生碰撞。
        self.outside = self.add("688002", "链外", "ic", 5000)
        self.inside = self.add("000001", "本链", "storage", 20)
        self.shared = self.add(None, "共享", "ic", 0)
        s.upsert_company_chain(self.shared, "storage", is_primary=False)
        s.upsert_balance_sheet(self.inside, "2025", "consolidated", {"total_assets": 100})
        s.upsert_balance_sheet(self.shared, "2025", "consolidated", {"net_assets": 40})

    def add(self, code, name, chain, revenue):
        cid = self.store.upsert_company(stock_code=code, short_name=name, full_name=name)
        self.store.upsert_company_chain(cid, chain)
        self.store.upsert_income_statement(cid, "2025", "consolidated", {"revenue": revenue})
        return cid

    def http(self):
        class Handler(service.AtlasServiceHandler):
            finreport_store = self.store
            def log_message(self, *args):
                pass

        server = service.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def request(path, data=None, **query):
            url = f"http://127.0.0.1:{server.server_port}/api/finreport/{path}"
            if query:
                url += "?" + urllib.parse.urlencode(query)
            put = isinstance(data, bytes)
            body = data if put or data is None else json.dumps(data).encode()
            req = urllib.request.Request(url, data=body, method="PUT" if put else None)
            if service.TOKEN:
                req.add_header("X-Atlas-Token", service.TOKEN)
            try:
                with client.open(req, timeout=10) as resp:
                    return resp.status, json.load(resp)
            except urllib.error.HTTPError as exc:
                return exc.code, json.load(exc)
        return request

    def test_unmatched_stock_does_not_expand_scope(self):
        avg = self.store.read_statement_averages
        for codes in (["000001", "999999"], ["000001", "688002"], ["000001", "000001.SZ", "1"]):
            with self.subTest(codes=codes):
                out = avg(chain_key="storage", codes=codes)
                self.assertEqual((out["isSampleCount"], out["isAvg"][0]), (1, 20))
        self.assertEqual(avg(chain_key="storage", codes=[])["sampleCount"], 0)
        self.assertEqual(avg(chain_key="storage", codes=["00001"])["sampleCount"], 0)
        self.assertEqual(avg(chain_key="storage")["isAvg"][0], 10)

    def test_explicit_ids_intersect_membership_and_count_each_field(self):
        request = self.http()
        status, data = request("statement-averages", {
            "chain": "储能", "companyIds": [self.inside, self.outside, self.shared, self.inside, 99999],
        })
        self.assertEqual(status, 200)
        self.assertEqual((data["isSampleCount"], data["isAvg"][0]), (2, 10))
        self.assertEqual(data["isCounts"][:2], [2, 0])
        self.assertEqual(data["bsCounts"][:3], [1, 1, 0])
        self.assertEqual(data["cfCounts"][0], 0)
        self.assertEqual(request("statement-averages", {"companyIds": []})[1]["sampleCount"], 0)
        self.assertEqual(request("statement-averages?chain=storage&codes=")[1]["sampleCount"], 0)
        self.assertEqual(request("statement-averages?chain=storage&companyIds=000001")[0], 400)
        for bad in ({"companyIds": ["000001"]}, {"companyIds": [True]}, {"codes": "688002"},
                    {"companyIds": [1], "codes": ["000001"]}):
            self.assertEqual(request("statement-averages", bad)[0], 400)

    def test_numeric_stock_cannot_select_an_unrelated_internal_id(self):
        request = self.http()
        for value in ("00001", "00001/checks", "000001.HK", "000001.SH", "1"):
            with self.subTest(value=value):
                self.assertEqual(request("companies/" + value)[0], 404)
        self.assertEqual(request("companies/000001")[1]["companyId"], self.inside)
        row = next(r for r in self.store.read_catalog()["companies"] if r["companyId"] == self.shared)
        self.assertEqual(row["id"], f"id:{self.shared}")
        self.assertFalse(row["stockCode"])
        self.assertNotEqual(row["board"], "A股")
        self.assertEqual(request(f"companies/id%3A{self.shared}")[1]["full"], "共享")
        page = request("companies", ids=f"00001,id:{self.shared},000001")[1]
        self.assertEqual([x["companyId"] for x in page["items"]], [self.shared, self.inside])

    def test_hk_single_upload_filename_and_conflicting_codes(self):
        request = self.http()
        name = "港股测试股份有限公司"
        data = _statement(name)
        filename = f"{name}_00666_2023-2025+2026H1_基础分析表.xlsx"
        params = dict(name=filename, chain="storage", segment="电池")
        for code in ("00600", "00666.SH"):
            self.assertEqual(request("workbook", data, stockCode=code, **params)[0], 400)
        self.assertEqual(request("workbook", _statement(name + "（00600.HK）"), **params)[0], 400)
        status, res = request("workbook", data, **params)
        self.assertEqual((status, res.get("stockCode")), (200, "00666"))
        for key in ("00666", "00666.HK", "0666.hk"):
            status, detail = request(f"companies/{key}")
            self.assertEqual((status, detail["full"], detail["board"]), (200, name, "港股"))
        stored = self.store._conn().execute(
            "SELECT stock_symbol,exchange,is_listed FROM fr_company WHERE stock_code='00666'"
        ).fetchone()
        self.assertEqual(tuple(stored), ("00666.HK", "港交所", 1))
        self.assertEqual(request("workbook", _statement("其他股份有限公司"), stockCode="00666",
                                 chain="storage", segment="电池")[0], 400)
        self.assertEqual(request("companies/00666")[1]["full"], name)

    def test_exact_hk_search_does_not_return_a_shares_by_prefix(self):
        self.add("000063", "同前缀", "storage", 80)
        self.add("00006", "港股", "storage", 30)
        for query in ("00006", "00006.HK", "0006.hk"):
            with self.subTest(query=query):
                for fn in (self.store.search_companies, self.store.query_companies_page):
                    self.assertEqual([r["id"] for r in fn(query=query)["items"]], ["00006"])
        self.assertEqual(self.store.search_companies(query="0000")["total"], 3)

    def test_catalog_exposes_only_verified_exchange_aliases(self):
        self.add("835179", "已核旧码", "storage", 10)
        self.add("920526", "已核新码", "storage", 10)
        cards = {c["id"]: c for c in self.store.read_catalog()["companies"]}
        self.assertEqual(cards["835179"]["stockCodeAliases"], ["920179"])
        self.assertEqual(cards["920526"]["stockCodeAliases"], ["831526"])
        self.assertEqual(cards["000001"].get("stockCodeAliases", []), [])

    def test_hk_parser_and_catalog(self):
        name = "甲股份有限公司"
        for title, path in [(name, "甲_00666_基础分析表.xlsx"), (name + "（0666.HK）", "表.xlsx"),
                            (name, "甲_0666.hk_基础分析表.xlsx")]:
            with self.subTest(title=title, path=path):
                parsed = parse_basic_workbook(_statement(title), file_name=path)
                self.assertEqual((parsed["stockCode"], parsed["stockSymbol"], parsed["companyTitle"]),
                                 ("00666", "00666.HK", name))
        for code in ("00666", "0666.HK", "00666.hk"):
            self.assertEqual(_extract_stock_code({"stockCode": code}), "00666")
        self.assertEqual(_extract_stock_code({"stockCode": "00666.HK;300757.SZ"}), "300757")
        self.assertEqual(_extract_stock_code({"stockCode": "666"}), "")
        self.assertEqual(parse_basic_workbook(_statement(name), file_name="202612/报表.xlsx")["stockCode"], "")
        with self.assertRaises(ValueError):
            parse_basic_workbook(_statement(name + "（00666.HK）"), file_name="甲_00600.xlsx")

    def test_hk_repair_copies_only_unique_verifiable_identities(self):
        from tools.repair_finreport_hk import repair

        atlas = service.AtlasStore(self.dir / "atlas.db")
        self.addCleanup(atlas.close)
        rows = []
        for idx, symbol in enumerate(("0666.HK", "00788", "00600", "00999;600123", "00600")):
            credit = f"9111000000000000{idx:02d}"
            name = f"示例{idx}股份有限公司"
            cid = self.store.upsert_company(full_name=name, short_name=name, credit_code=credit, is_listed=False)
            self.store.upsert_company_chain(cid, "storage")
            self.store.upsert_income_statement(cid, "2025", "consolidated", {"revenue": 21})
            rows.append(dict(id=str(idx), name=name, creditCode=credit if idx != 1 else "different",
                             stockCode=symbol, tags=["上市企业"]))
        atlas.upsert_file("storage", "企业信息表.xlsx", "企业信息表", b"test",
                          {"data": {"companies": rows, "relations": []}})
        output = self.dir / "copy.db"
        inputs = (self.store.db_path, self.dir / "atlas.db")
        self.assertEqual([x["code"] for x in repair(*inputs) if x["eligible"]], ["00666"])
        repair(*inputs, output=output)
        self.assertIsNone(self.store.resolve_company_id("00666"))
        with self.assertRaises(FileExistsError):
            repair(*inputs, output=output)
        with sqlite3.connect(output) as conn:
            self.assertEqual(conn.execute(
                "SELECT c.stock_code,c.exchange,c.is_listed,s.revenue FROM fr_company c "
                "JOIN fr_income_statement s USING(company_id) WHERE length(c.stock_code)=5"
            ).fetchall(), [("00666", "港交所", 1, 21)])
        conn.close()
        copy = FinReportStore(output)
        self.addCleanup(copy.close)
        self.assertEqual(copy.search_companies(query="00666")["total"], 1)
        self.assertFalse(any(x["eligible"] for x in repair(output, self.dir / "atlas.db")))

    def test_cli_updates_the_original_entity_without_copying_other_codes(self):
        from tools.update_finreport_workbooks import update_one

        path = self.dir / "共享_00666_基础分析表.xlsx"
        path.write_bytes(_statement("共享"))
        preview = update_one(self.store, path, dry_run=True)
        self.assertEqual((preview["companyId"], preview["stockCode"]), (self.shared, "00666"))
        self.assertIsNone(self.store.resolve_company_id("00666"))
        path = self.dir / "乙_000001_基础分析表.xlsx"
        path.write_bytes(_statement("乙股份有限公司"))
        with self.assertRaises(ValueError):
            update_one(self.store, path, dry_run=True)
