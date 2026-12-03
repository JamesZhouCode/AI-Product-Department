#!/usr/bin/env python3
"""将五页基础分析表（doc/基础分析表20261201.xlsx 模板）及三链企业清单导入 SQLite（agent/data/finreport.db）。

用法：
  # 1. 全量导入工作区 388 家上市企业（385 家集成电路 + 3 家跨链核心样本）及三链目录
  python3 tools/import_finreport_db.py

  # 2. 导入单份五页基础分析表 Excel（纯按 doc/基础分析表20261201.xlsx 模板）
  python3 tools/import_finreport_db.py --file path/to/公司_财报分析.xlsx \
      --stock-code 688385 --chain ic --segment 集成电路设计
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

import openpyxl

REPO_ROOT = Path(__file__).resolve().parents[1]
AGENT_DIR = REPO_ROOT / "agent"
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))

from finreport_atlas_sync import (  # noqa: E402
    DEFAULT_ATLAS_DB,
    load_homepage_chain_catalogs,
    resolve_company_homepage_memberships,
    sync_homepage_skeleton_to_store,
)
from finreport_parser import parse_basic_workbook  # noqa: E402
from finreport_store import (  # noqa: E402
    FinReportStore,
    PLANNED_CHAINS,
    normalize_chain_code,
    safe_div,
    to_float,
)

WORKSPACE_ROOT = Path("/Users/matthew/projects/财报")
DEFAULT_DB = AGENT_DIR / "data" / "finreport.db"
OUTPUT_DIR = WORKSPACE_ROOT / "output"

IC_DIR = WORKSPACE_ROOT / "集成电路" / "近年财报分析"
IC_LISTED_XLSX = WORKSPACE_ROOT / "集成电路" / "集成电路产业链上市企业清单.xlsx"
SIX_NEW_DIR = WORKSPACE_ROOT / "output" / "六家企业财报结果表_20261201重算"
DOC_IC_XLSX = WORKSPACE_ROOT / "doc" / "集成电路产业链企业清单.xlsx"
DOC_ES_XLSX = WORKSPACE_ROOT / "doc" / "储能产业链企业清单.xlsx"
DOC_AI_XLSX = WORKSPACE_ROOT / "doc" / "算力产业链企业清单.xlsx"

CORE_SIX_META: dict[str, dict[str, Any]] = {
    "688012": {
        "name": "中微公司",
        "full": "中微半导体设备（上海）股份有限公司",
        "chain": "ic",
        "seg": "集成电路装备",
        "subSeg": "半导体设备 · 刻蚀/薄膜设备",
        "tier": "行业龙头",
        "region": "上海",
        "board": "科创板",
        "new_folder": "中微公司",
        "cross_extra": [],
    },
    "002156": {
        "name": "通富微电",
        "full": "通富微电子股份有限公司",
        "chain": "ic",
        "seg": "集成电路封测",
        "subSeg": "集成电路封装测试",
        "tier": "重点骨干",
        "region": "江苏南通",
        "board": "深市主板",
        "new_folder": "通富微电",
        "cross_extra": [],
    },
    "300750": {
        "name": "宁德时代",
        "full": "宁德时代新能源科技股份有限公司",
        "chain": "storage",
        "seg": "储能电池本体",
        "subSeg": "动力与储能锂电池",
        "tier": "行业龙头",
        "region": "福建宁德",
        "board": "创业板",
        "new_folder": "宁德时代",
        "cross_extra": [("compute", "算电协同", "算力 · 算电协同")],
    },
    "300274": {
        "name": "阳光电源",
        "full": "阳光电源股份有限公司",
        "chain": "storage",
        "seg": "关键电力电子与器件",
        "subSeg": "光伏逆变器与储能系统",
        "tier": "行业龙头",
        "region": "安徽合肥",
        "board": "创业板",
        "new_folder": "阳光电源",
        "cross_extra": [("compute", "算电协同", "算力 · 算电协同")],
    },
    "688041": {
        "name": "海光信息",
        "full": "海光信息技术股份有限公司",
        "chain": "compute",
        "seg": "计算芯片与加速卡",
        "subSeg": "CPU / DCU 算力芯片",
        "tier": "L1 核心",
        "region": "天津/北京",
        "board": "科创板",
        "new_folder": "海光信息",
        "cross_extra": [("ic", "集成电路设计", "集成电路 · 集成电路设计")],
    },
    "000977": {
        "name": "浪潮信息",
        "full": "浪潮电子信息产业股份有限公司",
        "chain": "compute",
        "seg": "整机与存储系统",
        "subSeg": "AI 服务器与算力整机",
        "tier": "L1 核心",
        "region": "山东济南",
        "board": "深市主板",
        "new_folder": "浪潮信息",
        "cross_extra": [],
    },
}


def clean_str(value: Any, default: str = "") -> str:
    if value is None:
        return default
    if isinstance(value, (list, tuple, set)):
        parts = [clean_str(x) for x in value]
        parts = [p for p in parts if p]
        return "、".join(parts) if parts else default
    text = str(value).strip()
    return text if text else default


def infer_board(code: str, exchange_hint: str = "") -> str:
    c = clean_str(code)
    m = clean_str(exchange_hint)
    if c.startswith(("688", "689")):
        return "科创板"
    if c.startswith(("300", "301")):
        return "创业板"
    if c.startswith(("8", "4", "920")) or "BJ" in m or "北" in m:
        return "北交所"
    if c.startswith("60"):
        return "沪市主板"
    if c.startswith("00"):
        return "深市主板"
    return m or "A股"


def clean_region(branch: str) -> str:
    s = clean_str(branch)
    if not s:
        return "中国"
    s = re.sub(r"(省|市|自治区)?分行$", "", s)
    s = re.sub(r"总行营业部$", "北京", s)
    return s or "中国"


def short_company_name(full_name: str, aliases: list[str] | None = None) -> str:
    if aliases:
        clean_aliases = [
            clean_str(a)
            for a in aliases
            if clean_str(a)
            and len(clean_str(a)) <= 8
            and "股份" not in clean_str(a)
            and "有限" not in clean_str(a)
            and "集团" not in clean_str(a)
        ]
        if clean_aliases:
            clean_aliases.sort(key=lambda x: (len(x) < 2, len(x)))
            return clean_aliases[0]
    name = clean_str(full_name)
    for pat in (
        r"（.*?）",
        r"\(.*?\)",
        r"股份有限公司$",
        r"有限责任公司$",
        r"有限公司$",
        r"集团$",
    ):
        name = re.sub(pat, "", name)
    return name[:10] if name else clean_str(full_name)


def load_evidence(path: Path | None) -> dict[str, Any]:
    if not path or not path.exists():
        return {}
    if path.suffix == ".gz":
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def read_fact_yi(facts: dict[str, Any], period: str, name: str, cat: str = "facts") -> float | None:
    entry = facts.get(f"{period}|consolidated|{cat}|{name}")
    if entry is None:
        return None
    val = to_float(entry.get("value") if isinstance(entry, dict) else entry)
    if val is None:
        return None
    unit = clean_str(entry.get("unit") if isinstance(entry, dict) else "元")
    if unit == "元":
        return val / 1e8
    if unit == "万元":
        return val / 1e4
    return val


def extract_dim_rows_from_evidence(
    facts: dict[str, Any],
    dim: str,
    total_rev: dict[str, float | None],
    total_gp: dict[str, float | None],
) -> list[dict[str, Any]]:
    """从取数依据 facts 中提取分产品/分地区收入构成（仅作可选补充）。"""
    periods = ["2023", "2024", "2025", "2026H1"]
    by_label: dict[str, dict[str, dict[str, float | None]]] = {}
    order: list[str] = []

    for key, entry in facts.items():
        parts = key.split("|")
        if len(parts) != 4:
            continue
        p, scope, cat, tail = parts
        if p not in periods or scope != "consolidated" or cat != dim or "/" not in tail:
            continue
        lbl, measure = tail.rsplit("/", 1)
        if measure not in {"revenue", "cost"}:
            continue
        lbl = clean_str(lbl)
        if not lbl or lbl in {"合计", "总计", "小计"}:
            continue
        val = to_float(entry.get("value") if isinstance(entry, dict) else entry)
        if val is None:
            continue
        unit = clean_str(entry.get("unit") if isinstance(entry, dict) else "元")
        val_yi = val / 1e8 if unit == "元" else (val / 1e4 if unit == "万元" else val)
        if lbl not in by_label:
            by_label[lbl] = {pr: {"r": None, "c": None} for pr in periods}
            order.append(lbl)
        by_label[lbl][p]["r" if measure == "revenue" else "c"] = val_yi

    if not order:
        return []

    sum_r = {p: sum(v[p]["r"] for v in by_label.values() if v[p]["r"] is not None) for p in periods}
    sum_g = {
        p: sum(
            (v[p]["r"] - v[p]["c"])
            for v in by_label.values()
            if v[p]["r"] is not None and v[p]["c"] is not None
        )
        for p in periods
    }

    # 按 2025 收入降序排列
    order.sort(
        key=lambda lbl: -(by_label[lbl]["2025"]["r"] or by_label[lbl]["2024"]["r"] or by_label[lbl]["2023"]["r"] or 0.0)
    )

    rows: list[dict[str, Any]] = []
    for idx, lbl in enumerate(order):
        rec = by_label[lbl]
        for p in periods:
            rv, cv = rec[p]["r"], rec[p]["c"]
            if rv is None and cv is None:
                continue
            gv = (rv - cv) if (rv is not None and cv is not None) else None
            den_r = total_rev.get(p) or sum_r.get(p) or None
            den_g = total_gp.get(p) or sum_g.get(p) or None
            rows.append(
                {
                    "period_code": p,
                    "product_name": lbl,
                    "revenue": rv,
                    "revenue_share": safe_div(rv, den_r),
                    "cost": cv,
                    "gross_profit": gv,
                    "gross_margin": safe_div(gv, rv),
                    "gross_profit_share": safe_div(gv, den_g),
                    "display_order": idx,
                    "is_unfilled": False,
                    "caliber_flag": "",
                }
            )
    return rows


def seed_chains(store: FinReportStore) -> tuple[dict[str, str], dict[str, str]]:
    """读取 doc/ 下三条产业链清单，初始化 fr_chain / fr_chain_segment，并返回跨链信用代码映射。"""
    ic_segs: Counter[str] = Counter()
    if DOC_IC_XLSX.exists():
        wb = openpyxl.load_workbook(DOC_IC_XLSX, read_only=True, data_only=True)
        ws = wb[wb.sheetnames[0]]
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            if i <= 1:
                continue
            if row and len(row) > 9 and row[2]:
                seg = clean_str(row[9])
                if seg:
                    ic_segs[seg] += 1
        wb.close()

    es_segs: Counter[str] = Counter()
    es_by_cc: dict[str, str] = {}
    es_listed = 0
    if DOC_ES_XLSX.exists():
        wb = openpyxl.load_workbook(DOC_ES_XLSX, read_only=True, data_only=True)
        ws = wb[wb.sheetnames[0]]
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            if i == 0:
                continue
            if row and len(row) > 9 and row[1]:
                seg = clean_str(row[5])
                cc = clean_str(row[2])
                if seg:
                    es_segs[seg] += 1
                if cc:
                    es_by_cc[cc] = seg or "储能环节"
                if clean_str(row[9]) == "是":
                    es_listed += 1
        wb.close()

    ai_segs: Counter[str] = Counter()
    ai_by_cc: dict[str, str] = {}
    if DOC_AI_XLSX.exists():
        wb = openpyxl.load_workbook(DOC_AI_XLSX, read_only=True, data_only=True)
        ws = wb[wb.sheetnames[1]]
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            if i <= 3:
                continue
            if row and len(row) > 10 and row[1]:
                seg = clean_str(row[10])
                cc = clean_str(row[3])
                if seg:
                    ai_segs[seg] += 1
                if cc:
                    ai_by_cc[cc] = seg or "算力环节"
        wb.close()

    chain_defs = [
        (
            "ic",
            "integrated-circuit",
            "集成电路产业链",
            "集成电路",
            "SEMICONDUCTOR CHAIN",
            "高研发密度与国产替代毛利韧性 · 覆盖设计、装备、材料、制造与封测 6 大环节",
            "--chart-1",
            sum(ic_segs.values()) or 4848,
            385,
            1,
            [
                ("集成电路设计", ic_segs.get("集成电路设计", 2056)),
                ("集成电路装备", ic_segs.get("集成电路装备", 1007)),
                ("集成电路材料", ic_segs.get("集成电路材料", 702)),
                ("集成电路配套", ic_segs.get("集成电路配套", 373)),
                ("集成电路制造", ic_segs.get("集成电路制造", 368)),
                ("集成电路封测", ic_segs.get("集成电路封测", 342)),
            ],
        ),
        (
            "storage",
            "storage",
            "储能产业链",
            "储能",
            "ENERGY STORAGE CHAIN",
            "出海毛利溢价与高创现现金牛 · 锂电本体、变流器 PCS 与光储系统集成",
            "--chart-2",
            sum(es_segs.values()) or 2389,
            es_listed or 374,
            2,
            [
                ("电池主材与辅材", es_segs.get("电池主材与辅材", 427)),
                ("储能电池本体", es_segs.get("储能电池本体", 334)),
                ("智能制造装备", es_segs.get("智能制造装备", 320)),
                ("储能系统集成", es_segs.get("储能系统集成", 236)),
                ("关键电力电子与器件", es_segs.get("关键电力电子与器件", 214)),
                ("热管理与安全防护", es_segs.get("热管理与安全防护", 172)),
            ],
        ),
        (
            "compute",
            "compute",
            "算力产业链",
            "算力",
            "AI COMPUTING CHAIN",
            "AI 基建高速扩张 · 上游计算芯片高毛利与整机服务器高周转深度分化",
            "--chart-3",
            sum(ai_segs.values()) or 1758,
            246,
            3,
            [
                ("网络芯片与光互连", ai_segs.get("网络芯片与光互连", 403)),
                ("机房基础设施", ai_segs.get("机房基础设施", 361)),
                ("算力设施运营", ai_segs.get("算力设施运营", 335)),
                ("集成运维与安全信创", ai_segs.get("集成运维与安全信创", 99)),
                ("整机与存储系统", ai_segs.get("整机与存储系统", 76)),
                ("计算芯片与加速卡", ai_segs.get("计算芯片与加速卡", 42)),
            ],
        ),
    ]

    for (
        code,
        atlas_gid,
        name,
        short_name,
        en_label,
        tagline,
        color_token,
        pool_total,
        listed_target,
        sort_order,
        segs,
    ) in chain_defs:
        store.upsert_chain(
            code,
            atlas_group_id=atlas_gid,
            name=name,
            short_name=short_name,
            en_label=en_label,
            tagline=tagline,
            color_token=color_token,
            status="active",
            pool_total=pool_total,
            listed_target=listed_target,
            sort_order=sort_order,
        )
        store.replace_chain_segments(code, segs)

    for idx, pname in enumerate(PLANNED_CHAINS, start=10):
        short = pname.replace("产业链", "")
        store.upsert_chain(
            f"planned_{idx}",
            name=pname,
            short_name=short,
            status="planned",
            sort_order=idx,
        )

    return es_by_cc, ai_by_cc


def load_ic_listed_metadata() -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    by_cc: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    if not IC_LISTED_XLSX.exists():
        return by_cc, by_name

    wb = openpyxl.load_workbook(IC_LISTED_XLSX, read_only=True, data_only=True)
    ws = wb[wb.sheetnames[0]]
    for i, r in enumerate(ws.iter_rows(values_only=True)):
        if i <= 3 or not r or not r[0]:
            continue
        full = clean_str(r[0])
        cc = clean_str(r[1])
        qual = {
            "sevenCluster": clean_str(r[13]) == "是" if len(r) > 13 else False,
            "highTech": clean_str(r[14]) == "是" if len(r) > 14 else False,
            "techSme": clean_str(r[15]) == "是" if len(r) > 15 else False,
            "littleGiant": clean_str(r[16]) == "是" if len(r) > 16 else False,
            "srdiSme": clean_str(r[17]) == "是" if len(r) > 17 else False,
            "techInnovationDemo": clean_str(r[18]) == "是" if len(r) > 18 else False,
            "manufacturingChampion": clean_str(r[19]) == "是" if len(r) > 19 else False,
            "innovativeSme": clean_str(r[20]) == "是" if len(r) > 20 else False,
        }
        info = {
            "full": full,
            "cc": cc,
            "level1": clean_str(r[2], "集成电路设计"),
            "level2": clean_str(r[3]),
            "level3": clean_str(r[4]),
            "branch": clean_str(r[5]),
            "region": clean_region(clean_str(r[5])),
            "tier": clean_str(r[6], "上市企业"),
            "gb": (
                clean_str(r[8]) if len(r) > 8 else "",
                clean_str(r[9]) if len(r) > 9 else "",
                clean_str(r[10]) if len(r) > 10 else "",
                clean_str(r[11]) if len(r) > 11 else "",
            ),
            "qualifications": qual,
        }
        if cc:
            by_cc[cc] = info
        if full:
            by_name[full] = info
    wb.close()
    return by_cc, by_name


def enrich_parsed_with_evidence(parsed: dict[str, Any], facts: dict[str, Any]) -> list[dict[str, Any]]:
    """可选：把取数依据中的 5 个扩展列与 2022 期初余额补入 parsed，并返回分地区收入构成。"""
    if not facts:
        return []

    bs_map: dict[tuple[str, str], dict[str, float | None]] = parsed["bs"]
    cf_map: dict[tuple[str, str], dict[str, float | None]] = parsed["cf"]

    # 1. 补入 2022 期初资产负债余额（供 2023 ROE / 周转率精确计算）
    prev23_cols = {
        "total_assets": "total_assets",
        "net_assets": "net_assets",
        "current_assets_total": "current_assets_total",
        "accounts_receivable": "accounts_receivable",
        "inventory": "inventory",
        "fixed_assets": "fixed_assets",
        "parent_equity": "parent_equity",
    }
    prev_vals = {col: read_fact_yi(facts, "2023", fk, "previous") for col, fk in prev23_cols.items()}
    if any(v is not None for v in prev_vals.values()):
        bs_map[("2022", "consolidated")] = prev_vals

    # 2. 补入模板外 5 个预留扩展列（仅当取数依据存在对应值时填充）
    for period in ("2023", "2024", "2025", "2026H1"):
        if (period, "consolidated") in bs_map:
            row = bs_map[(period, "consolidated")]
            if row.get("parent_equity") is None:
                row["parent_equity"] = read_fact_yi(facts, period, "parent_equity")
            if row.get("current_portion_noncurrent_liab") is None:
                row["current_portion_noncurrent_liab"] = read_fact_yi(
                    facts, period, "current_portion_noncurrent_liabilities"
                )
            if row.get("bonds_payable") is None:
                row["bonds_payable"] = read_fact_yi(facts, period, "bonds_payable")

        if (period, "consolidated") in cf_map:
            cf_row = cf_map[(period, "consolidated")]
            if cf_row.get("depreciation") is None:
                cf_row["depreciation"] = read_fact_yi(facts, period, "depreciation")
            if cf_row.get("amortization") is None:
                cf_row["amortization"] = read_fact_yi(facts, period, "amortization")

    # 3. 提取分地区（以及无产品数据时的分产品兜底）
    is_map = parsed["is"]
    total_rev = {
        p: (is_map.get((p, "consolidated")) or {}).get("revenue") for p in ("2023", "2024", "2025", "2026H1")
    }
    total_gp = {
        p: (is_map.get((p, "consolidated")) or {}).get("gross_profit") for p in ("2023", "2024", "2025", "2026H1")
    }
    filled_prod = [r for r in parsed.get("rev_prod_rows", []) if not r.get("is_unfilled")]
    if not filled_prod:
        fallback_prod = extract_dim_rows_from_evidence(facts, "product", total_rev, total_gp)
        if fallback_prod:
            parsed["rev_prod_rows"] = fallback_prod

    return extract_dim_rows_from_evidence(facts, "region", total_rev, total_gp)


def import_company_workbook(
    store: FinReportStore,
    xlsx_path: Path,
    *,
    ev_path: Path | None,
    ic_by_cc: dict[str, dict[str, Any]],
    ic_by_name: dict[str, dict[str, Any]],
    es_by_cc: dict[str, str],
    ai_by_cc: dict[str, str],
    core_override: dict[str, Any] | None = None,
    store_blob: bool = False,
) -> tuple[str, dict[str, Any]]:
    raw_bytes = xlsx_path.read_bytes()
    parsed = parse_basic_workbook(raw_bytes)
    ev = load_evidence(ev_path)
    comp_ev = ev.get("company") or {}
    src_list = ev.get("source_list") or {}
    facts = ev.get("facts") or {}

    raw_code = clean_str(comp_ev.get("code"))
    if not raw_code:
        m = re.search(r"(\d{6})", xlsx_path.name)
        raw_code = m.group(1) if m else ""
    stock_code = raw_code.split(".")[0]
    stock_symbol = raw_code if "." in raw_code else None
    cc = clean_str(comp_ev.get("credit_code") or src_list.get("credit_code"))
    full_ev = clean_str(comp_ev.get("name") or parsed.get("companyTitle"))
    aliases = comp_ev.get("aliases") if isinstance(comp_ev.get("aliases"), list) else []
    exchange = clean_str(comp_ev.get("exchange"))

    ic_meta = ic_by_cc.get(cc) or ic_by_name.get(full_ev) or {}
    if not cc and ic_meta.get("cc"):
        cc = ic_meta["cc"]

    if core_override:
        short_name = core_override["name"]
        full_name = core_override["full"]
        primary_chain = core_override["chain"]
        level1 = core_override["seg"]
        level2 = core_override["subSeg"]
        level3 = ""
        tier = core_override["tier"]
        region = core_override["region"]
        board = core_override["board"]
        branch_name = ic_meta.get("branch", "")
        gb = ic_meta.get("gb", ("", "", "", ""))
        quals = ic_meta.get("qualifications", {})
    else:
        full_name = clean_str(ic_meta.get("full") or full_ev)
        short_name = short_company_name(full_name, aliases)
        primary_chain = "ic"
        level1 = clean_str(ic_meta.get("level1"), "集成电路设计")
        level2 = clean_str(ic_meta.get("level2"))
        level3 = clean_str(ic_meta.get("level3"))
        tier = clean_str(ic_meta.get("tier"), "上市企业")
        region = clean_str(ic_meta.get("region"), "中国")
        branch_name = clean_str(ic_meta.get("branch"))
        board = infer_board(stock_code, exchange)
        gb = ic_meta.get("gb", ("", "", "", ""))
        quals = ic_meta.get("qualifications", {})

    memberships: list[dict[str, Any]] = [
        {
            "chain_code": primary_chain,
            "is_primary": True,
            "level1_segment": level1,
            "level2_segment": level2,
            "level3_segment": level3,
            "tier": tier,
            "cross_label": "",
            "source_list": xlsx_path.name,
        }
    ]

    seen_chains = {primary_chain}
    if core_override and core_override.get("cross_extra"):
        for c_code, c_seg, c_label in core_override["cross_extra"]:
            if c_code not in seen_chains:
                seen_chains.add(c_code)
                memberships.append(
                    {
                        "chain_code": c_code,
                        "is_primary": False,
                        "level1_segment": c_seg,
                        "tier": tier,
                        "cross_label": c_label,
                        "source_list": "core_cross_map",
                    }
                )
    if cc:
        if "storage" not in seen_chains and cc in es_by_cc:
            seen_chains.add("storage")
            memberships.append(
                {
                    "chain_code": "storage",
                    "is_primary": False,
                    "level1_segment": es_by_cc[cc],
                    "tier": tier,
                    "cross_label": f"储能 · {es_by_cc[cc]}",
                    "source_list": DOC_ES_XLSX.name,
                }
            )
        if "compute" not in seen_chains and cc in ai_by_cc:
            seen_chains.add("compute")
            memberships.append(
                {
                    "chain_code": "compute",
                    "is_primary": False,
                    "level1_segment": ai_by_cc[cc],
                    "tier": tier,
                    "cross_label": f"算力 · {ai_by_cc[cc]}",
                    "source_list": DOC_AI_XLSX.name,
                }
            )

    extra_reg = enrich_parsed_with_evidence(parsed, facts)
    res = store.save_parsed_workbook(
        parsed,
        company_meta={
            "short_name": short_name,
            "full_name": full_name,
            "credit_code": cc or None,
            "stock_code": stock_code or None,
            "stock_symbol": stock_symbol,
            "exchange": exchange,
            "board": board,
            "aliases": aliases,
            "is_listed": bool(stock_code),
            "region": region,
            "branch_name": branch_name,
            "gb_industry": gb,
            "qualifications": quals,
        },
        chain_memberships=memberships,
        file_name=xlsx_path.name,
        raw_bytes=raw_bytes,
        store_blob=store_blob,
        operator="import_finreport_db",
        extra_region_rows=extra_reg or None,
    )
    return stock_code or str(res["companyId"]), res


def discover_v2_halfyear_dirs(output_dir: Path = OUTPUT_DIR) -> list[tuple[Path, Path, Path | None]]:
    """自动发现 output 目录下全部 v2 带半年报结果文件夹（v2_*半年报*）。

    返回 [(dir_path, xlsx_path, audit_evidence_path_or_None), ...]。
    """
    if not output_dir.exists():
        return []
    found: list[tuple[Path, Path, Path | None]] = []
    for d in sorted(p for p in output_dir.iterdir() if p.is_dir()):
        if not d.name.startswith("v2_") or "半年报" not in d.name:
            continue
        xlsxs = sorted(
            x for x in d.glob("*.xlsx") if not x.name.startswith("~$")
        )
        if not xlsxs:
            continue
        ev_json = d / "audit_evidence.json"
        found.append((d, xlsxs[0], ev_json if ev_json.exists() else None))
    return found


def import_v2_halfyear_overlay(
    store: FinReportStore,
    output_dir: Path,
    *,
    homepage_catalogs: dict[str, dict[str, Any]],
    ic_by_name: dict[str, dict[str, Any]],
    store_blob: bool = False,
) -> tuple[list[tuple[str, str, dict[str, Any]]], list[str]]:
    """将 output/v2_*半年报 下的最新 v2 财报结果写入 SQLite，主归属与一二级环节严格与产业链主页同源。"""
    updated: list[tuple[str, str, dict[str, Any]]] = []
    errors: list[str] = []

    for v2_dir, xlsx_path, ev_path in discover_v2_halfyear_dirs(output_dir):
        try:
            raw_bytes = xlsx_path.read_bytes()
            parsed = parse_basic_workbook(raw_bytes)
            ev = load_evidence(ev_path)
            comp_ev = ev.get("company") or {}

            stock_code = (
                clean_str(comp_ev.get("code")).split(".")[0]
                or parsed.get("stockCode")
                or (re.search(r"(\d{6})", xlsx_path.name).group(1) if re.search(r"(\d{6})", xlsx_path.name) else "")
            )
            exchange = clean_str(comp_ev.get("exchange"))
            stock_symbol = (
                parsed.get("stockSymbol")
                or (f"{stock_code}.{exchange}" if (stock_code and exchange in {"SH", "SZ", "BJ"}) else None)
            )
            full_name = clean_str(comp_ev.get("name") or parsed.get("companyTitle"))
            m_short = re.match(r"^v2_([^_]+)_", v2_dir.name)
            dir_short = m_short.group(1).strip() if m_short else ""

            # 仅把 doc 清单作为信用代码 / 分行 / 资质的被动补齐来源，绝不覆盖主页的一二级环节归属
            ic_meta = ic_by_name.get(full_name) or {}
            fallback_cc = clean_str(comp_ev.get("credit_code") or ic_meta.get("cc"))

            resolved = resolve_company_homepage_memberships(
                homepage_catalogs,
                stock_code=stock_code,
                credit_code=fallback_cc,
                full_name=full_name,
                short_name=dir_short,
            )

            if resolved["matched"]:
                hp_meta = resolved["meta"]
                memberships = resolved["memberships"]
                full_name = clean_str(hp_meta.get("full_name") or full_name)
                cc = clean_str(hp_meta.get("credit_code") or fallback_cc)
                aliases = hp_meta.get("aliases") or []
                short_name = dir_short or (aliases[0] if aliases else short_company_name(full_name))
                region = clean_str(hp_meta.get("region") or ic_meta.get("region"), "中国")
                board = clean_str(hp_meta.get("board")) or infer_board(stock_code, exchange)
            else:
                core = CORE_SIX_META.get(stock_code)
                cc = fallback_cc
                aliases = []
                if core:
                    short_name = core["name"]
                    full_name = core["full"]
                    primary_chain = core["chain"]
                    level1 = core["seg"]
                    level2 = core["subSeg"]
                    tier = core["tier"]
                    region = core["region"]
                    board = core["board"]
                else:
                    short_name = dir_short or short_company_name(full_name)
                    primary_chain = "ic"
                    level1 = clean_str(ic_meta.get("level1"), "集成电路设计")
                    level2 = clean_str(ic_meta.get("level2"))
                    tier = clean_str(ic_meta.get("tier"), "上市企业")
                    region = clean_str(ic_meta.get("region"), "中国")
                    board = infer_board(stock_code, exchange)
                memberships = [
                    {
                        "chain_code": primary_chain,
                        "is_primary": True,
                        "level1_segment": level1,
                        "level2_segment": level2,
                        "level3_segment": "",
                        "tier": tier,
                        "cross_label": "",
                        "source_list": f"{v2_dir.name}/{xlsx_path.name}",
                    }
                ]

            res = store.save_parsed_workbook(
                parsed,
                company_meta={
                    "short_name": short_name,
                    "full_name": full_name,
                    "credit_code": cc or None,
                    "stock_code": stock_code or None,
                    "stock_symbol": stock_symbol,
                    "exchange": exchange,
                    "board": board,
                    "aliases": aliases,
                    "is_listed": bool(stock_code),
                    "region": region,
                    "branch_name": clean_str(ic_meta.get("branch")),
                    "gb_industry": ic_meta.get("gb", ("", "", "", "")),
                    "qualifications": ic_meta.get("qualifications", {}),
                },
                chain_memberships=memberships,
                file_name=xlsx_path.name,
                raw_bytes=raw_bytes,
                store_blob=store_blob,
                operator="import_v2_halfyear",
                replace_memberships=True,
            )
            updated.append((stock_code, short_name, res))
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{v2_dir.name}: {exc}")

    return updated, errors


def import_v2_sync(
    db_path: Path,
    output_dir: Path = OUTPUT_DIR,
    *,
    v2_only: bool = False,
    store_blob: bool = False,
) -> None:
    """将 output/v2_*半年报 下的最新 v2 半年报结果同步到 SQLite，并与产业链主页一二级骨架严格对齐。"""
    if v2_only and db_path.exists():
        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{db_path}{suffix}")
            if p.exists():
                p.unlink()

    store = FinReportStore(db_path)
    try:
        homepage_catalogs = sync_homepage_skeleton_to_store(store, atlas_db_path=DEFAULT_ATLAS_DB)
        _, ic_by_name = load_ic_listed_metadata()
        updated, errors = import_v2_halfyear_overlay(
            store,
            output_dir,
            homepage_catalogs=homepage_catalogs,
            ic_by_name=ic_by_name,
            store_blob=store_blob,
        )
        store.analyze()
        if v2_only:
            store.vacuum()
        st = store.stats()
        size_kb = db_path.stat().st_size / 1024.0
        mode_lbl = "纯 v2 半年报建库（主页骨架同源）" if v2_only else "v2 半年报增量覆盖同步（主页骨架同源）"
        print(f"{mode_lbl}完成：{db_path}（Schema v{st['schemaVersion']}，体积 {size_kb:.1f} KB，库内共 {st['companies']} 户）")
        print(f"  本次同步 v2 半年报：{len(updated)} 户 | 失败：{len(errors)}")
        for sc, name, res in updated:
            detail = store.read_company_detail(sc)
            k = detail["kpi"] if detail else {}
            h1 = detail["halfYear"]["periodCode"] if (detail and detail.get("halfYear")) else "无"
            prods = [p["l"] for p in (detail.get("revProd") or [])] if detail else []
            print(
                f"  ✓ {name}({sc}) [{detail.get('chain')} · {detail.get('seg')} / {detail.get('subSeg')}] "
                f"cross={detail.get('cross')} | 勾稽={res['checksPassed']}/{res['checksTotal']} "
                f"| rev25={k.get('rev25')} gm25={k.get('gm25')} | 半年报={h1} | 产品线({len(prods)})"
            )
        for err in errors:
            print("  ERR:", err)
    finally:
        store.close()


def import_all(db_path: Path, *, output_dir: Path = OUTPUT_DIR, store_blob: bool = False) -> None:
    store = FinReportStore(db_path)
    try:
        es_by_cc, ai_by_cc = seed_chains(store)
        ic_by_cc, ic_by_name = load_ic_listed_metadata()

        imported: set[str] = set()
        errors: list[str] = []

        # 1. 导入 385 家集成电路上市企业基础分析表
        if IC_DIR.exists():
            for d in sorted(p for p in IC_DIR.iterdir() if p.is_dir()):
                xlsxs = sorted(d.glob("*_财报分析.xlsx"))
                if not xlsxs:
                    continue
                ev_gz = sorted(d.glob("取数依据.json.gz"))
                ev_path = ev_gz[0] if ev_gz else None
                m = re.search(r"(\d{6})", xlsxs[0].name)
                code = m.group(1) if m else ""
                try:
                    cid_str, _ = import_company_workbook(
                        store,
                        xlsxs[0],
                        ev_path=ev_path,
                        ic_by_cc=ic_by_cc,
                        ic_by_name=ic_by_name,
                        es_by_cc=es_by_cc,
                        ai_by_cc=ai_by_cc,
                        core_override=CORE_SIX_META.get(code),
                        store_blob=store_blob,
                    )
                    imported.add(cid_str)
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"{d.name}: {exc}")

        # 2. 导入非 IC 核心样本（宁德时代、阳光电源、浪潮信息）
        for code, meta in CORE_SIX_META.items():
            if code in imported:
                continue
            folder = SIX_NEW_DIR / meta["new_folder"]
            xlsxs = sorted(folder.glob("*.xlsx"))
            ev_json = folder / "取数依据.json"
            if not xlsxs:
                errors.append(f"缺少样本工作簿：{code}")
                continue
            try:
                cid_str, _ = import_company_workbook(
                    store,
                    xlsxs[0],
                    ev_path=ev_json if ev_json.exists() else None,
                    ic_by_cc=ic_by_cc,
                    ic_by_name=ic_by_name,
                    es_by_cc=es_by_cc,
                    ai_by_cc=ai_by_cc,
                    core_override=meta,
                    store_blob=store_blob,
                )
                imported.add(cid_str)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"核心样本 {code}: {exc}")

        # 3. 最高优先级覆盖：自动导入 output/v2_*半年报 下的最新 v2 半年报结果，并与产业链主页骨架对齐
        homepage_catalogs = sync_homepage_skeleton_to_store(store, atlas_db_path=DEFAULT_ATLAS_DB)
        v2_updated, v2_errors = import_v2_halfyear_overlay(
            store,
            output_dir,
            homepage_catalogs=homepage_catalogs,
            ic_by_name=ic_by_name,
            store_blob=store_blob,
        )
        errors.extend(v2_errors)

        store.analyze()
        st = store.stats()
        size_mb = db_path.stat().st_size / (1024 * 1024)
        print(f"导入完成：{db_path}（体积 {size_mb:.2f} MB，Schema v{st['schemaVersion']}）")
        print(f"  企业总数：{st['companies']} 户 | 其中已切换 v2 半年报：{len(v2_updated)} 户 | 报告期：{st['periods']}")
        for ch in st["chains"]:
            print(
                f"  - {ch['name']} ({ch['code']}): 主归属 {ch['primaryCompanies']} 户，"
                f"跨链协入 {ch['crossCompanies']} 户（清单池 {ch['poolTotal']}）"
            )
        print(f"  勾稽校验汇总：{st['reconciliation']}")
        print(f"  导入失败：{len(errors)}")
        for err in errors[:10]:
            print("   ERR:", err)

        if v2_updated:
            print("\n已覆盖为最新 v2 半年报的企业：")
            for sc, name, res in v2_updated:
                print(f"  ✓ {name}({sc}) 勾稽通过 {res['checksPassed']}/{res['checksTotal']}")
    finally:
        store.close()


def import_single(args: argparse.Namespace) -> None:
    xlsx_path = Path(args.file).expanduser().resolve()
    if not xlsx_path.exists():
        raise SystemExit(f"文件不存在：{xlsx_path}")
    store = FinReportStore(Path(args.db))
    try:
        if not store.stats()["chains"]:
            homepage_catalogs = sync_homepage_skeleton_to_store(store, atlas_db_path=DEFAULT_ATLAS_DB)
        else:
            homepage_catalogs = load_homepage_chain_catalogs(atlas_db_path=DEFAULT_ATLAS_DB)
        raw_bytes = xlsx_path.read_bytes()
        parsed = parse_basic_workbook(raw_bytes)
        code = clean_str(args.stock_code).split(".")[0] or parsed.get("stockCode") or ""
        if not code:
            m = re.search(r"(\d{6})", xlsx_path.name)
            code = m.group(1) if m else ""
        full_name = clean_str(args.full_name) or parsed.get("companyTitle") or xlsx_path.stem
        short_name = clean_str(args.short_name) or short_company_name(full_name)
        credit_code = clean_str(args.credit_code)
        region = clean_str(args.region)
        board = infer_board(code)

        memberships: list[dict[str, Any]] = []
        if not clean_str(args.segment):
            resolved = resolve_company_homepage_memberships(
                homepage_catalogs,
                stock_code=code,
                credit_code=credit_code,
                full_name=full_name,
                short_name=short_name,
                preferred_chain=clean_str(args.chain),
            )
            if resolved["matched"]:
                memberships = resolved["memberships"]
                hp_meta = resolved["meta"]
                credit_code = credit_code or clean_str(hp_meta.get("credit_code"))
                region = region or clean_str(hp_meta.get("region"))
                board = clean_str(hp_meta.get("board")) or board
                full_name = clean_str(hp_meta.get("full_name") or full_name)

        if not memberships:
            chain_code = normalize_chain_code(args.chain or "ic")
            memberships = [
                {
                    "chain_code": chain_code,
                    "is_primary": True,
                    "level1_segment": clean_str(args.segment),
                    "level2_segment": clean_str(args.sub_segment),
                    "tier": clean_str(args.tier, "上市企业"),
                    "source_list": xlsx_path.name,
                }
            ]

        res = store.save_parsed_workbook(
            parsed,
            company_meta={
                "short_name": short_name,
                "full_name": full_name,
                "credit_code": credit_code or None,
                "stock_code": code or None,
                "stock_symbol": parsed.get("stockSymbol") or None,
                "board": board,
                "is_listed": bool(code),
                "region": region or "中国",
            },
            chain_memberships=memberships,
            file_name=xlsx_path.name,
            raw_bytes=raw_bytes,
            store_blob=args.store_blob,
            operator="cli_single",
            replace_memberships=bool(not clean_str(args.segment) and memberships),
        )
        print(
            f"单户导入成功：{short_name}({code or res['companyId']}) [{parsed.get('templateVer')}] -> "
            f"batch={res['batchId']}，勾稽通过 {res['checksPassed']}/{res['checksTotal']}"
        )
    finally:
        store.close()


def load_batch_catalog_csv(batch_dir: Path) -> dict[str, dict[str, str]]:
    """读取 v2 批量目录下的企业目录 CSV（如 385家企业目录.csv），提供标准证券简称与代码。"""
    by_code: dict[str, dict[str, str]] = {}
    csv_files = sorted(batch_dir.glob("*企业目录*.csv")) or sorted(batch_dir.glob("*目录*.csv"))
    if not csv_files:
        return by_code
    with csv_files[0].open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            raw_code = clean_str(row.get("证券代码") or row.get("股票代码") or row.get("code"))
            sc = raw_code.split(".")[0]
            if sc:
                by_code[sc] = {
                    "stock_symbol": raw_code if "." in raw_code else "",
                    "short_name": clean_str(row.get("证券简称") or row.get("简称")),
                    "full_name": clean_str(row.get("企业全称") or row.get("公司全称")),
                    "level1": clean_str(row.get("一级环节")),
                    "level2": clean_str(row.get("二级环节")),
                }
    return by_code


def import_v2_batch_dir(
    db_path: Path,
    batch_dir: Path,
    *,
    homepage_only: bool = True,
    reset: bool = False,
    preferred_chain: str = "ic",
    store_blob: bool = False,
) -> None:
    """导入 v2 批量成果目录（如 output/v2/全量385家），严格对齐产业链主页一二级骨架与跨链归属。"""
    if not batch_dir.exists() or not batch_dir.is_dir():
        raise SystemExit(f"v2 批量目录不存在：{batch_dir}")

    if reset and db_path.exists():
        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{db_path}{suffix}")
            if p.exists():
                p.unlink()

    store = FinReportStore(db_path)
    try:
        homepage_catalogs = sync_homepage_skeleton_to_store(store, atlas_db_path=DEFAULT_ATLAS_DB)
        _, ic_by_name = load_ic_listed_metadata()
        csv_by_code = load_batch_catalog_csv(batch_dir)

        dirs = sorted(p for p in batch_dir.iterdir() if p.is_dir())
        imported_count = 0
        skipped_not_in_homepage: list[tuple[str, str]] = []
        empty_report_companies: list[tuple[str, str]] = []
        errors: list[str] = []
        chain_prim_cnt: Counter[str] = Counter()
        cross_total = 0

        for d in dirs:
            xlsxs = sorted(x for x in d.glob("*.xlsx") if not x.name.startswith("~$"))
            if not xlsxs:
                continue
            xlsx_path = xlsxs[0]
            ev_path = d / "audit_evidence.json"
            try:
                raw_bytes = xlsx_path.read_bytes()
                parsed = parse_basic_workbook(raw_bytes)
                ev = load_evidence(ev_path if ev_path.exists() else None)
                comp_ev = ev.get("company") or {}

                stock_code = (
                    clean_str(comp_ev.get("code")).split(".")[0]
                    or parsed.get("stockCode")
                    or (re.search(r"(\d{5,6})", d.name).group(1) if re.search(r"(\d{5,6})", d.name) else "")
                )
                csv_meta = csv_by_code.get(stock_code) or {}
                exchange = clean_str(comp_ev.get("exchange"))
                stock_symbol = (
                    parsed.get("stockSymbol")
                    or csv_meta.get("stock_symbol")
                    or (f"{stock_code}.{exchange}" if (stock_code and exchange in {"SH", "SZ", "BJ"}) else None)
                )
                full_name = clean_str(
                    comp_ev.get("name") or csv_meta.get("full_name") or parsed.get("companyTitle")
                )
                csv_short = clean_str(csv_meta.get("short_name"))

                ic_meta = ic_by_name.get(full_name) or {}
                fallback_cc = clean_str(comp_ev.get("credit_code") or ic_meta.get("cc"))

                resolved = resolve_company_homepage_memberships(
                    homepage_catalogs,
                    stock_code=stock_code,
                    credit_code=fallback_cc,
                    full_name=full_name,
                    short_name=csv_short,
                    preferred_chain=preferred_chain,
                )

                if not resolved["matched"]:
                    if homepage_only:
                        skipped_not_in_homepage.append((stock_code, csv_short or full_name))
                        continue
                    l1_raw = clean_str(csv_meta.get("level1") or ic_meta.get("level1"), "待研判")
                    if l1_raw == "集成电路装备":
                        l1_raw = "基础电路装备"
                    memberships = [
                        {
                            "chain_code": normalize_chain_code(preferred_chain or "ic"),
                            "is_primary": True,
                            "level1_segment": l1_raw,
                            "level2_segment": clean_str(csv_meta.get("level2") or ic_meta.get("level2")),
                            "level3_segment": "",
                            "tier": clean_str(ic_meta.get("tier"), "上市企业"),
                            "cross_label": "",
                            "source_list": f"{batch_dir.name}/{xlsx_path.name}",
                        }
                    ]
                    cc = fallback_cc
                    aliases = [csv_short] if csv_short else []
                    short_name = csv_short or short_company_name(full_name)
                    region = clean_str(ic_meta.get("region"), "中国")
                    board = infer_board(stock_code, exchange)
                else:
                    hp_meta = resolved["meta"]
                    memberships = resolved["memberships"]
                    full_name = clean_str(hp_meta.get("full_name") or full_name)
                    cc = clean_str(hp_meta.get("credit_code") or fallback_cc)
                    aliases = list(hp_meta.get("aliases") or [])
                    if csv_short and csv_short not in aliases:
                        aliases.insert(0, csv_short)
                    short_name = csv_short or (aliases[0] if aliases else short_company_name(full_name))
                    region = clean_str(hp_meta.get("region") or ic_meta.get("region"), "中国")
                    board = clean_str(hp_meta.get("board")) or infer_board(stock_code, exchange)

                if not parsed["bs"] and not parsed["is"]:
                    empty_report_companies.append((stock_code, short_name))

                store.save_parsed_workbook(
                    parsed,
                    company_meta={
                        "short_name": short_name,
                        "full_name": full_name,
                        "credit_code": cc or None,
                        "stock_code": stock_code or None,
                        "stock_symbol": stock_symbol,
                        "exchange": exchange,
                        "board": board,
                        "aliases": aliases,
                        "is_listed": bool(stock_code),
                        "region": region,
                        "branch_name": clean_str(ic_meta.get("branch")),
                        "gb_industry": ic_meta.get("gb", ("", "", "", "")),
                        "qualifications": ic_meta.get("qualifications", {}),
                    },
                    chain_memberships=memberships,
                    file_name=xlsx_path.name,
                    raw_bytes=raw_bytes,
                    store_blob=store_blob,
                    operator="import_v2_batch",
                    replace_memberships=True,
                )
                imported_count += 1
                chain_prim_cnt[memberships[0]["chain_code"]] += 1
                cross_total += max(0, len(memberships) - 1)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{d.name}: {exc}")

        store.analyze()
        if reset:
            store.vacuum()
        st = store.stats()
        size_mb = db_path.stat().st_size / (1024 * 1024)
        print(
            f"v2 批量导入完成：{db_path}（Schema v{st['schemaVersion']}，体积 {size_mb:.2f} MB，"
            f"库内共 {st['companies']} 户）"
        )
        print(
            f"  本次导入：{imported_count} 户 | 主链分布：{dict(chain_prim_cnt)} | "
            f"跨链关联：{cross_total} 条 | 未在主页跳过：{len(skipped_not_in_homepage)} 户 | 失败：{len(errors)}"
        )
        for ch in st["chains"]:
            print(
                f"  - {ch['name']} ({ch['code']}): 主归属 {ch['primaryCompanies']} 户，"
                f"跨链协入 {ch['crossCompanies']} 户（主页在链池 {ch['poolTotal']}，上市 {ch['listedTarget']}）"
            )
        print(f"  报告期：{st['periods']} | 勾稽汇总：{st['reconciliation']}")
        if empty_report_companies:
            print(f"  注（尚无定期报告原值，仅建档）：{empty_report_companies}")
        for err in errors[:10]:
            print("  ERR:", err)
    finally:
        store.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="将五页/v2基础分析表导入 SQLite 财报库")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="SQLite 数据库路径（默认 agent/data/finreport.db）")
    parser.add_argument("--v2-dir", default=str(OUTPUT_DIR), help="v2 半年报结果根目录（默认 /Users/matthew/projects/财报/output）")
    parser.add_argument("--v2-batch-dir", default="", help="v2 批量企业结果目录（如 output/v2/全量385家）")
    parser.add_argument("--homepage-only", action="store_true", help="批量导入时仅纳入命中产业链主页清单的企业")
    parser.add_argument("--reset", action="store_true", help="批量导入前重置目标库并执行 VACUUM")
    parser.add_argument("--preferred-chain", default="ic", help="多链命中时的优先主链（默认 ic）")
    parser.add_argument("--v2-sync", action="store_true", help="仅将 output/v2_*半年报 下的最新 v2 结果增量覆盖同步入库（秒级）")
    parser.add_argument("--v2-only", action="store_true", help="重置目标库并仅导入 output/v2_*半年报 下的最新 v2 结果")
    parser.add_argument("--file", default="", help="单份基础分析表 Excel 路径；留空则按模式批量导入")
    parser.add_argument("--stock-code", default="", help="单户导入时的 6 位股票代码")
    parser.add_argument("--credit-code", default="", help="单户导入时的统一社会信用代码")
    parser.add_argument("--short-name", default="", help="单户导入时的企业简称")
    parser.add_argument("--full-name", default="", help="单户导入时的工商全称")
    parser.add_argument("--chain", default="ic", help="所属主产业链（ic/storage/compute 或中文）")
    parser.add_argument("--segment", default="", help="一级产业环节（留空自动按主页清单匹配）")
    parser.add_argument("--sub-segment", default="", help="二级产业环节（留空自动按主页清单匹配）")
    parser.add_argument("--tier", default="上市企业", help="客户分层标签")
    parser.add_argument("--region", default="中国", help="地区")
    parser.add_argument("--store-blob", action="store_true", help="是否同时将 Excel 原件存入 fr_import_batch.raw_blob")
    args = parser.parse_args()

    if args.file:
        import_single(args)
    elif args.v2_batch_dir:
        import_v2_batch_dir(
            Path(args.db),
            Path(args.v2_batch_dir),
            homepage_only=args.homepage_only,
            reset=args.reset,
            preferred_chain=args.preferred_chain,
            store_blob=args.store_blob,
        )
    elif args.v2_sync or args.v2_only:
        import_v2_sync(
            Path(args.db),
            Path(args.v2_dir),
            v2_only=args.v2_only,
            store_blob=args.store_blob,
        )
    else:
        import_all(Path(args.db), output_dir=Path(args.v2_dir), store_blob=args.store_blob)


if __name__ == "__main__":
    main()
