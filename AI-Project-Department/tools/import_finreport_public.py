#!/usr/bin/env python3
"""用东方财富 F10 公开财报数据灌入 agent/data/finreport.db（财报分析页）。

上游的《五页基础分析表》属于私有工作簿（不在仓库里），本地跑财报分析页时用本脚本
从东财公开接口抓三张报表（合并口径，2023 年起全部年报 + 季报/半年报），映射成
五页模板的字段结构后落库，金额统一换算为「亿元」（与模板口径一致）。

用法：
    python tools/import_finreport_public.py                # 全量（三链上市企业去重）
    python tools/import_finreport_public.py --limit 20     # 每条链最多 20 家，快速验证
    python tools/import_finreport_public.py --workers 6    # 并发数（默认 4，SQLite 写锁下不宜过高）

企业清单来源：frontend/public/data/industries/companies-storage.json / companies-compute.json
+ atlas.db 里管理员上传的集成电路企业；只取有股票代码的上市主体。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "agent"))

from finreport_atlas_sync import (  # noqa: E402
    load_homepage_chain_catalogs,
    resolve_company_homepage_memberships,
    sync_homepage_skeleton_to_store,
)
from finreport_store import FinReportStore  # noqa: E402

DB_PATH = REPO / "agent" / "data" / "finreport.db"
ATLAS_DB = REPO / "agent" / "data" / "atlas.db"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Referer": "https://emweb.securities.eastmoney.com/",
}
API = "https://datacenter.eastmoney.com/securities/api/data/v1/get"

# ---------- field mapping: schema col <- eastmoney key ----------
BS_MAP = {
    "total_assets": "TOTAL_ASSETS",
    "net_assets": "TOTAL_EQUITY",
    "current_assets_total": "TOTAL_CURRENT_ASSETS",
    "cash": "MONETARYFUNDS",
    "trading_financial_assets": "TRADE_FINASSET",
    "accounts_receivable": "ACCOUNTS_RECE",
    "prepayments": "PREPAYMENT",
    "other_receivables": "OTHER_RECE",
    "inventory": "INVENTORY",
    "noncurrent_assets_total": "TOTAL_NONCURRENT_ASSETS",
    "long_term_equity_investment": "LONG_EQUITY_INVEST",
    "available_for_sale_financial_assets": "AVAILABLE_SALE_FINASSET",
    "fixed_assets": "FIXED_ASSET",
    "construction_in_progress": "CIP",
    "intangible_assets": "INTANGIBLE_ASSET",
    "current_liabilities_total": "TOTAL_CURRENT_LIAB",
    "short_term_borrowings": "SHORT_LOAN",
    "accounts_payable": "ACCOUNTS_PAYABLE",
    "advances_from_customers": "ADVANCE_RECEIVABLES",
    "other_payables": "OTHER_PAYABLE",
    "noncurrent_liabilities_total": "TOTAL_NONCURRENT_LIAB",
    "long_term_borrowings": "LONG_LOAN",
    "long_term_payables": "LONG_PAYABLE",
    "paid_in_capital": "SHARE_CAPITAL",
    "capital_reserve": "CAPITAL_RESERVE",
    "retained_earnings": "UNASSIGN_RPOFIT",
    "parent_equity": "TOTAL_PARENT_EQUITY",
    "current_portion_noncurrent_liab": "NONCURRENT_LIAB_1YEAR",
    "bonds_payable": "BOND_PAYABLE",
}

IS_MAP = {
    "revenue": "TOTAL_OPERATE_INCOME",
    "cost_of_revenue": "OPERATE_COST",
    "taxes_and_surcharges": "OPERATE_TAX_ADD",
    "selling_expenses": "SALE_EXPENSE",
    "admin_expenses": "MANAGE_EXPENSE",
    "rd_expenses": "RESEARCH_EXPENSE",
    "finance_expenses": "FINANCE_EXPENSE",
    "interest_expense": "FE_INTEREST_EXPENSE",
    "interest_income": "FE_INTEREST_INCOME",
    "other_income": "OTHER_INCOME",
    "investment_income": "INVEST_INCOME",
    "fair_value_change_income": "FAIRVALUE_CHANGE_INCOME",
    "credit_impairment_loss": "CREDIT_IMPAIRMENT_INCOME",
    "asset_impairment_loss": "ASSET_IMPAIRMENT_INCOME",
    "asset_disposal_income": "ASSET_DISPOSAL_INCOME",
    "operating_profit": "OPERATE_PROFIT",
    "nonoperating_income": "NONBUSINESS_INCOME",
    "nonoperating_expense": "NONBUSINESS_EXPENSE",
    "total_profit": "TOTAL_PROFIT",
    "income_tax_expense": "INCOME_TAX",
    "net_profit": "NETPROFIT",
    "parent_net_profit": "PARENT_NETPROFIT",
    "minority_profit": "MINORITY_INTEREST",
}

CF_MAP = {
    "operating_net_cashflow": "NETCASH_OPERATE",
    "cash_from_sales": "SALES_SERVICES",
    "tax_refunds": "RECEIVE_TAX_REFUND",
    "other_operating_cash_in": "RECEIVE_OTHER_OPERATE",
    "operating_cash_in_total": "TOTAL_OPERATE_INFLOW",
    "cash_for_goods_services": "BUY_SERVICES",
    "cash_to_employees": "PAY_STAFF_CASH",
    "cash_for_taxes": "PAY_ALL_TAX",
    "other_operating_cash_out": "PAY_OTHER_OPERATE",
    "operating_cash_out_total": "TOTAL_OPERATE_OUTFLOW",
    "investing_net_cashflow": "NETCASH_INVEST",
    "cash_recover_investments": "WITHDRAW_INVEST",
    "cash_investment_returns": "RECEIVE_INVEST_INCOME",
    "cash_dispose_long_assets": "DISPOSAL_LONG_ASSET",
    "cash_dispose_subsidiaries": "DISPOSAL_SUBSIDIARY_OTHER",
    "other_investing_cash_in": "RECEIVE_OTHER_INVEST",
    "investing_cash_in_total": "TOTAL_INVEST_INFLOW",
    "cash_construct_long_assets": "CONSTRUCT_LONG_ASSET",
    "cash_investments_paid": "INVEST_PAY_CASH",
    "cash_acquire_subsidiaries": "OBTAIN_SUBSIDIARY_OTHER",
    "other_investing_cash_out": "PAY_OTHER_INVEST",
    "investing_cash_out_total": "TOTAL_INVEST_OUTFLOW",
    "financing_net_cashflow": "NETCASH_FINANCE",
    "cash_investments_received": "ACCEPT_INVEST_CASH",
    "cash_minority_investments": "SUBSIDIARY_ACCEPT_INVEST",
    "cash_borrowings_received": "RECEIVE_LOAN_CASH",
    "other_financing_cash_in": "RECEIVE_OTHER_FINANCE",
    "financing_cash_in_total": "TOTAL_FINANCE_INFLOW",
    "cash_debt_repaid": "PAY_DEBT_CASH",
    "cash_dividends_interest": "ASSIGN_DIVIDEND_PORFIT",
    "cash_minority_dividends": "SUBSIDIARY_PAY_DIVIDEND",
    "other_financing_cash_out": "PAY_OTHER_FINANCE",
    "financing_cash_out_total": "TOTAL_FINANCE_OUTFLOW",
    "depreciation": "FA_IR_DEPR",
    "amortization": "IA_AMORTIZE",
}


def http_json(url: str, retries: int = 3) -> dict:
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=25) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError(f"请求失败: {last}")


def fetch_report(report: str, secucode: str) -> list[dict]:
    url = (
        f"{API}?reportName=RPT_F10_FINANCE_{report}&columns=ALL"
        f"&filter=(SECUCODE%3D%22{secucode}%22)"
        "&pageNumber=1&pageSize=60&sortTypes=-1&sortColumns=REPORT_DATE"
        "&source=HSF10&client=PC"
    )
    payload = http_json(url)
    data = ((payload or {}).get("result") or {}).get("data") or []
    return data


def period_of(raw: str) -> tuple[str, int, str] | None:
    date = str(raw or "")[:10]
    if len(date) < 10:
        return None
    year = int(date[:4])
    md = date[5:]
    if md == "12-31":
        return str(year), year, "FY"
    if md == "06-30":
        return f"{year}H1", year, "H1"
    if md == "03-31":
        return f"{year}Q1", year, "Q1"
    if md == "09-30":
        return f"{year}Q3", year, "Q3"
    return None


def num(row: dict, key: str) -> float | None:
    v = row.get(key)
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).replace(",", ""))
    except ValueError:
        return None


def scale(value: float | None) -> float | None:
    """元 → 亿元（与上游基础分析表口径一致）。"""
    return None if value is None else round(value / 1e8, 6)


def build_parsed(bs_rows, is_rows, cf_rows) -> dict:
    bs, is_, cf = {}, {}, {}
    liabilities: dict[str, float | None] = {}
    for rows, mapping, target in (
        (bs_rows, BS_MAP, bs),
        (is_rows, IS_MAP, is_),
        (cf_rows, CF_MAP, cf),
    ):
        for row in rows:
            per = period_of(row.get("REPORT_DATE"))
            if not per:
                continue
            p_code, year = per[0], per[1]
            if year < 2023:
                continue
            if p_code in target:
                continue
            # 上游模板金额口径为「亿元」，东财返回「元」，统一 /1e8
            target[p_code] = {col: scale(num(row, key)) for col, key in mapping.items()}
            if target is bs:
                liabilities[p_code] = scale(num(row, "TOTAL_LIABILITIES"))
    for p_code, vals in bs.items():
        ta = vals.get("total_assets")
        tl = liabilities.get(p_code)
        vals["debt_ratio"] = round(tl / ta, 6) if (ta and tl is not None and ta != 0) else None
    for p_code, vals in is_.items():
        rev = vals.get("revenue")
        cost = vals.get("cost_of_revenue")
        if rev is not None and cost is not None:
            vals["gross_profit"] = round(rev - cost, 6)
        period_exp = sum(v for v in (vals.get("selling_expenses"), vals.get("admin_expenses"), vals.get("rd_expenses"), vals.get("finance_expenses")) if v is not None)
        vals["period_expenses"] = round(period_exp, 6) if period_exp else None
        op = vals.get("operating_profit")
        noncore = sum(v for v in (vals.get("other_income"), vals.get("investment_income"), vals.get("fair_value_change_income"), vals.get("credit_impairment_loss"), vals.get("asset_impairment_loss"), vals.get("asset_disposal_income")) if v is not None)
        vals["noncore_operating_items"] = round(noncore, 6)
        vals["core_operating_profit"] = round(op - noncore, 6) if op is not None else None

    out = {"templateVer": "public_em_2026", "notes": {}, "rev_prod_rows": []}
    out["bs"] = {(p, "consolidated"): v for p, v in bs.items()}
    out["is"] = {(p, "consolidated"): v for p, v in is_.items()}
    out["cf"] = {(p, "consolidated"): v for p, v in cf.items()}
    return out


def load_companies(limit_per_chain: int | None) -> list[dict]:
    items: list[dict] = []
    for code, fname, group in (
        ("storage", "companies-storage.json", "storage"),
        ("compute", "companies-compute.json", "compute"),
    ):
        path = REPO / "frontend" / "public" / "data" / "industries" / fname
        data = json.loads(path.read_text(encoding="utf-8"))
        for c in data.get("companies") or []:
            if not c.get("stockCode"):
                continue
            items.append({**c, "chain_key": code, "group": group})
    # 集成电路只认 atlas 上传数据
    from atlas_store import AtlasStore

    atlas = AtlasStore(ATLAS_DB)
    try:
        merged = atlas.read_merged("integrated-circuit", trim=True)
    finally:
        atlas.close()
    for c in ((merged or {}).get("data") or {}).get("companies") or []:
        if not c.get("stockCode"):
            continue
        items.append({**c, "chain_key": "ic", "group": "integrated-circuit"})
    # 按股票代码去重，保留首条（链优先级 ic > storage > compute 已在 append 顺序里）
    seen: dict[str, dict] = {}
    for item in items:
        code = str(item.get("stockCode") or "").strip()
        if not code:
            continue
        if code not in seen:
            seen[code] = item
    out = list(seen.values())
    if limit_per_chain:
        buckets: dict[str, list[dict]] = {}
        for item in out:
            buckets.setdefault(item["chain_key"], []).append(item)
        out = []
        for chain in ("ic", "storage", "compute"):
            out.extend(buckets.get(chain, [])[:limit_per_chain])
    return out


def region_text(region: Any) -> str:
    """企业 region 可能是 {province, city, district} 或纯文本，统一成省市文本。"""
    if isinstance(region, dict):
        parts = [str(region.get(k) or "").strip() for k in ("province", "city", "district")]
        return "".join(p for p in parts if p)
    return str(region or "").strip()


def secucode_of(stock_code: str) -> str:
    code = str(stock_code).strip().split(".")[0]
    if code.startswith(("60", "68", "90")):
        return f"{code}.SH"
    if code.startswith(("00", "30", "20")):
        return f"{code}.SZ"
    if code.startswith(("8", "4", "920")):
        return f"{code}.BJ"
    return f"{code}.SH"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="每条链最多导入多少家（0=全部）")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--db", default=str(DB_PATH))
    args = ap.parse_args()

    store = FinReportStore(args.db)
    if not store.stats()["chains"]:
        sync_homepage_skeleton_to_store(store, atlas_db_path=ATLAS_DB)
    catalogs = load_homepage_chain_catalogs(atlas_db_path=ATLAS_DB)

    companies = load_companies(args.limit or None)
    print(f"待导入 {len(companies)} 家（去重后）", flush=True)

    def one(item: dict) -> tuple[str, str]:
        code = str(item["stockCode"]).strip()
        secu = secucode_of(code)
        bs_rows = fetch_report("GBALANCE", secu)
        is_rows = fetch_report("GINCOME", secu)
        cf_rows = fetch_report("GCASHFLOW", secu)
        parsed = build_parsed(bs_rows, is_rows, cf_rows)
        if not parsed["bs"]:
            raise RuntimeError("无资产负债表数据")
        resolved = resolve_company_homepage_memberships(
            catalogs,
            stock_code=code,
            credit_code=str(item.get("creditCode") or ""),
            full_name=str(item.get("name") or ""),
            short_name=str(item.get("stockName") or item.get("name") or ""),
            preferred_chain=item["chain_key"],
        )
        memberships = resolved["memberships"] if resolved.get("matched") else [
            {
                "chain_code": item["chain_key"],
                "is_primary": True,
                "level1_segment": (item.get("level1") or [""])[0] if isinstance(item.get("level1"), list) else str(item.get("level1") or ""),
                "level2_segment": (item.get("level2") or [""])[0] if isinstance(item.get("level2"), list) else str(item.get("level2") or ""),
                "tier": "上市企业",
                "source_list": "public-em",
            }
        ]
        store.save_parsed_workbook(
            parsed,
            company_meta={
                "short_name": str(item.get("stockName") or item.get("name") or code),
                "full_name": str(item.get("name") or ""),
                "credit_code": str(item.get("creditCode") or "") or None,
                "stock_code": code,
                "stock_symbol": secu,
                "is_listed": True,
                "region": region_text(item.get("region")),
            },
            chain_memberships=memberships,
            file_name=f"{code}_public_em.json",
            raw_bytes=None,
            store_blob=False,
            operator="public_em_import",
            replace_memberships=False,
        )
        return code, str(item.get("name") or "")

    ok = fail = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(one, item): item for item in companies}
        for idx, fut in enumerate(as_completed(futures), start=1):
            item = futures[fut]
            try:
                code, name = fut.result()
                ok += 1
                if idx % 20 == 0 or idx <= 5:
                    print(f"[{idx}/{len(companies)}] ok {code} {name}", flush=True)
            except Exception as exc:  # noqa: BLE001
                fail += 1
                print(f"[{idx}/{len(companies)}] FAIL {item.get('stockCode')} {item.get('name')}: {exc}", flush=True)
    print(f"完成：成功 {ok}，失败 {fail}；库统计 {store.stats()['companies']} 家")
    store.close()


if __name__ == "__main__":
    main()
