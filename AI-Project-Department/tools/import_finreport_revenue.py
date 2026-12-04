#!/usr/bin/env python3
"""补充「营业收入构成」：从东财主营构成接口抓按产品 / 按地区拆分，写入 fr_revenue_composition。

用法（需先跑 tools/import_finreport_public.py）：
    python tools/import_finreport_revenue.py
    python tools/import_finreport_revenue.py --dates 2025-12-31
"""

from __future__ import annotations

import argparse
import sys
import time
import urllib.request
import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "agent"))
from finreport_store import FinReportStore  # noqa: E402

DB = REPO / "agent" / "data" / "finreport.db"
API = "https://datacenter.eastmoney.com/securities/api/data/v1/get"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}


def fetch(secucode: str, report_date: str) -> list[dict]:
    url = (
        f"{API}?reportName=RPT_F10_FN_MAINOP&columns=ALL"
        f"&filter=(SECUCODE%3D%22{secucode}%22)(REPORT_DATE%3D%27{report_date}%27)"
        "&pageNumber=1&pageSize=60&source=HSF10&client=PC"
    )
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=25) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            return ((payload.get("result") or {}).get("data") or [])
        except Exception:  # noqa: BLE001
            time.sleep(0.6 * (attempt + 1))
    return []


def to_yi(v):
    return None if v is None else round(float(v) / 1e8, 6)


def to_float(v):
    return None if v is None else float(v)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dates", default="2025-12-31,2024-12-31")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    dates = [d.strip() for d in args.dates.split(",") if d.strip()]

    store = FinReportStore(DB)
    rows = store._conn().execute("SELECT company_id, stock_code, stock_symbol FROM fr_company ORDER BY company_id").fetchall()
    targets = [(r["company_id"], r["stock_code"], r["stock_symbol"]) for r in rows if r["stock_symbol"]]
    print(f"目标 {len(targets)} 家，报告期 {dates}", flush=True)

    def one(item):
        cid, code, secu = item
        parsed_periods: dict[str, str] = {"2025-12-31": "2025", "2024-12-31": "2024"}
        prod, region = [], []
        for date in dates:
            period_code = parsed_periods.get(date, date[:4])
            for r in fetch(secu, date):
                name = (r.get("ITEM_NAME") or "").strip()
                if not name:
                    continue
                dim = "region" if str(r.get("MAINOP_TYPE")) == "2" else "product"
                item_row = {
                    "period_code": period_code,
                    "product_name": name,
                    "revenue": to_yi(r.get("MAIN_BUSINESS_INCOME")),
                    "revenue_share": to_float(r.get("MBI_RATIO")),
                    "cost": to_yi(r.get("MAIN_BUSINESS_COST")),
                    "gross_profit": to_yi(r.get("MAIN_BUSINESS_RPOFIT")),
                    "gross_margin": to_float(r.get("GROSS_RPOFIT_RATIO")),
                    "display_order": int(r.get("RANK") or 0) or None,
                }
                (region if dim == "region" else prod).append(item_row)
        if prod:
            store.replace_revenue_composition(cid, prod, dim_type="product")
        if region:
            store.replace_revenue_composition(cid, region, dim_type="region")
        return code, len(prod), len(region)

    ok = fail = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(one, t): t for t in targets}
        for i, fut in enumerate(as_completed(futures), 1):
            t = futures[fut]
            try:
                code, np_, nr = fut.result()
                ok += 1
                if i % 25 == 0:
                    print(f"[{i}/{len(targets)}] {code} 产品{np_} 地区{nr}", flush=True)
            except Exception as exc:  # noqa: BLE001
                fail += 1
                print(f"[{i}/{len(targets)}] FAIL {t[1]}: {exc}", flush=True)
    print(f"完成：成功 {ok} 失败 {fail}", flush=True)
    store.close()


if __name__ == "__main__":
    main()
