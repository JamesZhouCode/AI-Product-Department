#!/usr/bin/env python3
"""用《基础分析表》工作簿（五页模板）覆盖更新 agent/data/finreport.db 里的单家企业财报。

与 tools/import_finreport_public.py（东财公开接口补数）互补：那份是"全网口径"的兜底，
这份是"以业务给的表格为准"——已有财报变动时需先复核，再以本次返回的摘要确认，
工作簿没有的期次（如季报）与维度（如按地区收入）保持不动。

用法：
    python tools/update_finreport_workbooks.py "路径/A_基础分析表.xlsx" ["路径/B.xlsx" ...]
    python tools/update_finreport_workbooks.py --dir "G:/.../财报分析"        # 目录下全部 *_基础分析表.xlsx
    python tools/update_finreport_workbooks.py --dir ... --dry-run           # 只比对，不落库

覆盖范围（每家企业）：
- 资产负债表 / 利润表 / 现金流量表：工作簿里的每个（报告期 × 合并/本部）按非空值更新；
  模板外的 5 个可选列（归母净资产、一年内到期非流动负债、应付债券、折旧、摊销）
  新值为空时保留库内已有补录值。
- 营业收入构成（按产品）：工作簿覆盖的期次整段替换，其余期次（如 2026H1）保留。
- 落库后自动重算物化 KPI、FTS5 检索与 13 条勾稽校验。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "agent"))

from finreport_atlas_sync import (  # noqa: E402
    load_homepage_chain_catalogs,
    resolve_company_homepage_memberships,
)
from finreport_parser import parse_basic_workbook  # noqa: E402
from finreport_review import ReviewRequired  # noqa: E402
from finreport_store import FinReportStore, zip_company_name, zip_stock_code  # noqa: E402

DB_PATH = REPO / "agent" / "data" / "finreport.db"
ATLAS_DB = REPO / "agent" / "data" / "atlas.db"

REV_COLS = (
    "period_code",
    "product_name",
    "product_seq",
    "revenue",
    "revenue_share",
    "cost",
    "gross_profit",
    "gross_margin",
    "gross_profit_share",
    "display_order",
    "is_unfilled",
    "caliber_flag",
)


def existing_company(conn: sqlite3.Connection, stock_code: str, full_name: str) -> dict | None:
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT company_id, short_name, full_name, credit_code, stock_code, stock_symbol, region, is_listed"
        " FROM fr_company WHERE stock_code = ? OR full_name = ?",
        (stock_code, full_name),
    ).fetchall()
    if not rows:
        return None
    current = dict(rows[0])
    if (len(rows) > 1 or (current["stock_code"] and zip_stock_code(current["stock_code"]) != zip_stock_code(stock_code))
            or (full_name.endswith("公司") and zip_company_name(current["full_name"]) != zip_company_name(full_name))):
        raise ValueError("工作簿与已有企业的证券代码或全称冲突，未写入。")
    return current


def existing_memberships(conn: sqlite3.Connection, company_id: int) -> list[dict]:
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT chain_code, is_primary, level1_segment, level2_segment, level3_segment, tier, cross_label, source_list"
        " FROM fr_company_chain WHERE company_id = ?",
        (company_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def existing_product_rows(conn: sqlite3.Connection, company_id: int) -> list[dict]:
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        f"SELECT {', '.join(REV_COLS)} FROM fr_revenue_composition"
        " WHERE company_id = ? AND dim_type = 'product' ORDER BY period_code, display_order",
        (company_id,),
    ).fetchall()
    return [
        {**dict(r), "is_unfilled": bool(r["is_unfilled"])}
        for r in rows
    ]


def update_one(store: FinReportStore, path: Path, *, dry_run: bool = False,
               review_token: str = "", allow_product_removals: bool = False) -> dict:
    raw = path.read_bytes()
    parsed = parse_basic_workbook(raw, file_name=path.name)
    code = parsed["stockCode"]
    if not code:
        raise ValueError(f"{path.name}：没解析到股票代码")
    conn = store._conn()  # noqa: SLF001 —— 只读查询，写操作走 save_parsed_workbook
    current = existing_company(conn, code, parsed["companyTitle"])
    workbook_periods = {p for p, _ in parsed["bs"].keys()}
    workbook_rev_periods = {row["period_code"] for row in parsed["rev_prod_rows"]}

    if current:
        meta = {
            "short_name": current["short_name"],
            "full_name": current["full_name"] or parsed["companyTitle"],
            "credit_code": current["credit_code"],
            "stock_code": code,
            "stock_symbol": current["stock_symbol"] or parsed["stockSymbol"],
            "is_listed": True,
            "region": current["region"],
        }
        memberships = existing_memberships(conn, current["company_id"])
        company_id = current["company_id"]
    else:
        meta = {
            "short_name": parsed["companyTitle"],
            "full_name": parsed["companyTitle"],
            "credit_code": None,
            "stock_code": code,
            "stock_symbol": parsed["stockSymbol"],
            "is_listed": True,
            "region": "",
        }
        memberships = []
        company_id = None

    if not memberships:
        catalogs = load_homepage_chain_catalogs(atlas_db_path=ATLAS_DB)
        resolved = resolve_company_homepage_memberships(
            catalogs,
            stock_code=code,
            credit_code=meta["credit_code"] or "",
            full_name=meta["full_name"],
            short_name=meta["short_name"],
            preferred_chain="ic",
        )
        memberships = (
            resolved["memberships"]
            if resolved.get("matched")
            else [
                {
                    "chain_code": "ic",
                    "is_primary": True,
                    "level1_segment": "",
                    "level2_segment": "",
                    "tier": "上市企业",
                    "source_list": "workbook",
                }
            ]
        )

    # 营收构成：工作簿覆盖的期次替换，其余期次（东财补的 2026H1 等）保留
    kept_rows: list[dict] = []
    if company_id:
        kept_rows = [
            row
            for row in existing_product_rows(conn, company_id)
            if row["period_code"] not in workbook_rev_periods
        ]
    parsed["rev_prod_rows"] = kept_rows + list(parsed["rev_prod_rows"])

    summary = {
        "file": path.name,
        "stockCode": code,
        "company": meta["full_name"],
        "companyId": company_id,
        "periods": sorted(workbook_periods),
        "scopes": sorted({s for _, s in parsed["bs"].keys()}),
        "productRows": len(parsed["rev_prod_rows"]),
        "keptProductRows": len(kept_rows),
    }

    if dry_run:
        summary["applied"] = False
        return summary

    result = store.save_parsed_workbook(
        parsed,
        company_meta=meta,
        chain_memberships=memberships,
        file_name=path.name,
        raw_bytes=raw,
        review_token=review_token,
        allow_product_removals=allow_product_removals,
        store_blob=True,
        operator="workbook_update",
        replace_memberships=False,
    )
    summary.update(result)
    summary["applied"] = True
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="按基础分析表工作簿更新单家企业财报")
    parser.add_argument("files", nargs="*", help="xlsx 路径（可多个）")
    parser.add_argument("--dir", help="目录：处理其下全部 *_基础分析表.xlsx")
    parser.add_argument("--dry-run", action="store_true", help="只解析比对，不写库")
    parser.add_argument("--db", default=str(DB_PATH), help=f"财报库路径（默认 {DB_PATH}）")
    parser.add_argument("--review-token", default="", help="确认上次复核的单份工作簿及库内版本")
    parser.add_argument("--allow-product-removals", action="store_true", help="确认新分类中不再列示的旧分项可移除")
    args = parser.parse_args()

    paths = [Path(p) for p in args.files]
    if args.dir:
        paths += sorted(Path(args.dir).glob("*_基础分析表.xlsx"))
    paths = [p for p in paths if p.exists()]
    if not paths:
        print("没有可处理的工作簿")
        return 1

    if args.review_token and len(paths) != 1:
        parser.error("复核凭据仅可用于对应的单份工作簿。")
    store = FinReportStore(args.db)
    failures = 0
    try:
        for path in paths:
            try:
                info = update_one(store, path, dry_run=args.dry_run, review_token=args.review_token,
                                  allow_product_removals=args.allow_product_removals)
                flag = "OK " if info["applied"] else "DRY"
                print(
                    f"[{flag}] {info['stockCode']} {info['company']} "
                    f"期次={','.join(info['periods'])} 口径={'/'.join(info['scopes'])} "
                    f"营收构成行={info['productRows']}（保留 {info['keptProductRows']}）"
                    + (
                        f" 勾稽 {info.get('checksPassed')}/{info.get('checksTotal')}"
                        if info["applied"]
                        else ""
                    ),
                    flush=True,
                )
            except ReviewRequired as exc:
                failures += 1
                print(f"[待复核] {path.name} {exc}", flush=True)
                print(json.dumps(exc.review, ensure_ascii=False, indent=2), flush=True)
            except Exception as exc:  # noqa: BLE001
                failures += 1
                print(f"[FAIL] {path.name}: {exc}", flush=True)
    finally:
        store.close()
    print(f"完成：成功 {len(paths) - failures}，失败 {failures}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
