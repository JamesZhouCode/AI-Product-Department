"""按本地企业名录核对缺失的港股代码。默认预览，--output 只写入新建副本。"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import tempfile
from collections import defaultdict
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "agent"))

from atlas_store import AtlasStore
from compat import safe_unlink
from finreport_atlas_sync import CHAIN_SOURCE_SPECS, catalog_stock_codes, normalize_company_name
from finreport_store import FinReportStore, security_code, utc_now


def _readonly(path: Path):
    conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def _catalog(path: Path):
    # AtlasStore 启动时会检查并升级表结构，只在临时快照上调用它。
    with tempfile.TemporaryDirectory() as folder:
        snapshot = Path(folder) / "atlas.db"
        with closing(_readonly(path)) as source, closing(sqlite3.connect(snapshot)) as target:
            source.backup(target)
        with closing(AtlasStore(snapshot)) as atlas:
            for spec in CHAIN_SOURCE_SPECS:
                merged = atlas.read_merged(spec["atlas_group_id"], trim=True) or {}
                for item in merged.get("data", {}).get("companies", []):
                    yield spec["chain_code"], item


def _plan(db, atlas):
    # 不能仅凭简称、同名或任意一个数字推断主体。保留所有链的冲突证据。
    by_name, by_credit, by_code = (defaultdict(set) for _ in range(3))
    codes, chains = defaultdict(set), defaultdict(set)
    for chain, item in _catalog(atlas):
        name = normalize_company_name(item.get("fullName") or item.get("name"))
        credit = str(item.get("creditCode") or "").strip().upper()
        key = (name, credit)
        by_name[name].add(credit)
        by_credit[credit].add(name)
        for code in catalog_stock_codes(item):
            by_code[code].add(key)
            codes[key].add(code)
            if "上市企业" in (item.get("tags") or []):
                chains[key].add(chain)
    members = defaultdict(set)
    for cid, chain in db.execute("SELECT company_id,chain_code FROM fr_company_chain"):
        members[cid].add(chain)
    taken = {row[0] for row in db.execute("SELECT stock_code FROM fr_company WHERE stock_code IS NOT NULL")}
    missing = db.execute(
        "SELECT company_id,full_name,credit_code,stock_symbol,exchange,board FROM fr_company "
        "WHERE stock_code IS NULL OR stock_code='' ORDER BY company_id"
    )
    for row in missing:
        cid = row["company_id"]
        name = normalize_company_name(row["full_name"])
        credit = (row["credit_code"] or "").strip().upper()
        key = (name, credit)
        code = next(iter(codes[key])) if len(codes[key]) == 1 else ""
        matched = sorted(members[cid] & chains[key])
        if not name or len(credit) != 18 or by_name[name] != {credit} or by_credit[credit] != {name}:
            reason = "企业全称和信用代码无法唯一对应"
        elif len(code) != 5 or by_code[code] != {key} or code in taken:
            reason = "港股代码缺失、重复、已占用或存在其他证券代码"
        elif not matched:
            reason = "未在已归属链的上市企业名录中核实"
        elif (row["exchange"] not in ("", "港交所") or row["board"] not in ("", "港股")
              or (row["stock_symbol"] and security_code(row["stock_symbol"]) != code)):
            reason = "与既有交易所、板块或交易代码冲突"
        else:
            reason = ""
        yield dict(companyId=cid, fullName=row["full_name"], code=code, chains=matched,
                   eligible=not reason, reason=reason)


def repair(db: Path, atlas: Path, *, output: Path | None = None):
    """使用同一快照预览和写入。既有库的表结构、报表、主键和链归属均保持原样。"""
    with closing(_readonly(db)) as source:
        if output is None:
            source.execute("BEGIN")
            return list(_plan(source, atlas))
        # 排他创建，禁止误用源文件或覆盖任何已有副本。
        with output.open("xb"):
            pass
        try:
            with closing(sqlite3.connect(output)) as dest:
                source.backup(dest)
                dest.row_factory = sqlite3.Row
                changes = list(_plan(dest, atlas))
                with dest:
                    for change in changes:
                        if not change["eligible"]:
                            continue
                        cid, code = change["companyId"], change["code"]
                        dest.execute(
                            "UPDATE fr_company SET stock_code=?,stock_symbol=?,exchange='港交所',"
                            "board='港股',is_listed=1,updated_at=? WHERE company_id=?",
                            (code, code + ".HK", utc_now(), cid),
                        )
                        FinReportStore._refresh_fts_rows(dest, company_id=cid)
                    if (dest.execute("PRAGMA integrity_check").fetchone()[0] != "ok"
                            or dest.execute("PRAGMA foreign_key_check").fetchone()):
                        raise ValueError("修复副本完整性检查未通过")
            return changes
        except BaseException:
            safe_unlink(output)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=ROOT / "agent/data/finreport.db")
    parser.add_argument("--atlas", type=Path, default=ROOT / "agent/data/atlas.db")
    parser.add_argument("--output", type=Path, help="新财报库文件名，必须尚不存在")
    args = parser.parse_args()
    result = repair(args.db, args.atlas, output=args.output)
    print(json.dumps({"output": str(args.output) if args.output else None,
                      "eligible": sum(row["eligible"] for row in result),
                      "companies": result}, ensure_ascii=False, indent=2))
