#!/usr/bin/env python3
"""Build offline financial-report dataset for the FinReport (财报分析) tab.

Reads local verified workbooks + evidence JSONs (385 IC listed companies + 3 non-IC
core chain samples = 388 unique A-share listed companies) and outputs:
  - frontend/public/data/finreport/index.json        (catalog + chain meta + 9-metric KPIs)
  - frontend/public/data/finreport/companies/{id}.json  (4-sheet deep-dive payload)

All calculations follow v2.0 design spec:
  - Corrected gross margin: (营业收入 - 营业成本) / 营业收入
  - Full-scope net profit & ROE for the 9 overview metrics; parent ROE retained for entity chips/DuPont
  - Exclude invalid denominators (e.g. avg net assets <= 0) -> null
  - Normalize every scalar metadata field strictly to str (never list)
"""

from __future__ import annotations

import glob
import gzip
import json
import math
import os
import re
from collections import Counter
from pathlib import Path
from typing import Any

import openpyxl

REPO_ROOT = Path(__file__).resolve().parents[1]
WORKSPACE_ROOT = Path("/Users/matthew/projects/财报")

IC_DIR = WORKSPACE_ROOT / "集成电路" / "近年财报分析"
IC_LISTED_XLSX = WORKSPACE_ROOT / "集成电路" / "集成电路产业链上市企业清单.xlsx"
IC_INDEX_XLSX = IC_DIR / "逐户财报分析索引.xlsx"

SIX_NEW_DIR = WORKSPACE_ROOT / "output" / "六家企业财报结果表_20261201重算"
SIX_OLD_DIR = WORKSPACE_ROOT / "output" / "产业链六家样本_2023-2025年财报分析"

DOC_IC_XLSX = WORKSPACE_ROOT / "doc" / "集成电路产业链企业清单.xlsx"
DOC_ES_XLSX = WORKSPACE_ROOT / "doc" / "储能产业链企业清单.xlsx"
DOC_AI_XLSX = WORKSPACE_ROOT / "doc" / "算力产业链企业清单.xlsx"

OUT_DIR = REPO_ROOT / "frontend" / "public" / "data" / "finreport"
COMP_OUT_DIR = OUT_DIR / "companies"

# Canonical v2.0 Schema (matches code/design/interactive_prototype.html)
BS_ROWS = [
    "总资产",
    "净资产",
    "资产负债率（%）",
    "流动资产合计",
    "货币资金",
    "交易性金融资产",
    "应收账款",
    "预付账款",
    "其他应收款",
    "存货",
    "长期股权投资",
    "可供出售金融资产",
    "固定资产",
    "在建工程",
    "无形资产",
    "流动负债合计",
    "短期借款",
    "应付账款",
    "预收账款",
    "其他应付款",
    "长期借款",
    "长期应付款",
    "实收资本",
    "资本公积",
    "未分配利润",
]

IS_ROWS = [
    ["营业收入", 0],
    ["营业成本", 0],
    ["毛利润", 0],
    ["期间费用", 0],
    ["税金及附加", 4],
    ["销售费用", 4],
    ["管理费用", 4],
    ["研发费用", 4],
    ["财务费用", 4],
    ["其中：利息费用", 5],
    ["利息收入", 8],
    ["核心经营利润", 0],
    ["非核心经营损益合计", 0],
    ["其他收益", 8],
    ["投资收益", 8],
    ["公允价值变动收益", 3],
    ["信用减值损失", 3],
    ["资产减值损失", 3],
    ["资产处置收益", 3],
    ["营业利润", 0],
    ["营业外收入", 7],
    ["营业外支出", 10],
    ["利润总额", 0],
    ["所得税费用", 7],
    ["净利润", 0],
    ["归属于母公司股东的净利润", 6],
    ["少数股东损益", 4],
]

DP_ROWS = [
    ["ROE净资产收益率（归母）", "ROE净资产收益率（归母）", "归母净利润÷平均归母净资产"],
    ["盈利能力", "归母销售净利率", "归母净利润÷营业收入"],
    ["运营效率", "总资产周转率", "营业收入÷平均总资产"],
    ["财务杠杆", "权益乘数（归母）", "平均总资产÷平均归母净资产"],
    ["ROE净资产收益率（全口径）", "ROE净资产收益率（全口径）", "净利润÷平均所有者权益合计"],
    ["盈利能力", "销售净利率", "净利润÷营业收入"],
    ["运营效率", "总资产周转率", "营业收入÷平均总资产"],
    ["财务杠杆", "权益乘数", "平均总资产÷平均所有者权益合计"],
]

PA_SECS = [
    {
        "title": "1. 盈利能力指标",
        "short": "盈利能力",
        "items": [
            ["销售净利率", "净利润÷营业收入"],
            ["息税前利润率", "（税前利润+财务费用）÷营业收入"],
            ["毛利率", "(营业收入-营业成本)÷营业收入"],
            ["有效所得税率", "所得税费用÷利润总额"],
            ["税金及附加率", "税金及附加÷营业收入"],
        ],
    },
    {
        "title": "2. 费用率指标",
        "short": "费用率",
        "items": [
            ["财务费用率", "财务费用÷营业收入"],
            ["销售费用率", "销售费用÷营业收入"],
            ["管理费用率", "管理费用÷营业收入"],
            ["研发费用率", "研发费用÷营业收入"],
            ["期间费用率合计", "（销售+管理+研发+财务费用）÷营业收入"],
        ],
    },
    {
        "title": "3. 财务杠杆指标",
        "short": "财务杠杆",
        "items": [
            ["权益乘数", "平均总资产÷平均所有者权益合计"],
            ["资产负债率", "负债合计÷资产总计"],
            ["流动比率", "流动资产÷流动负债"],
            ["有息负债占负债比", "(短借+一年内到期+长借+应付债券)÷负债合计"],
            ["利息负担率", "利润总额÷息税前利润EBIT"],
            ["利息保障倍数", "息税前利润÷利息费用"],
        ],
    },
    {
        "title": "4. 运营效率指标",
        "short": "运营效率",
        "items": [
            ["总资产周转率", "营业收入÷平均总资产"],
            ["流动资产周转率", "营业收入÷平均流动资产"],
            ["应收账款周转率", "营业收入÷平均应收账款"],
            ["存货周转率", "营业成本÷平均存货"],
            ["固定资产周转率", "营业收入÷平均固定资产"],
        ],
    },
    {
        "title": "5. 创现能力指标",
        "short": "创现能力",
        "items": [
            ["利润现金含量", "经营活动现金流净额÷净利润"],
            ["销售创现率", "经营活动现金流净额÷营业收入"],
            ["总资产创现率", "经营活动现金流净额÷总资产"],
            ["投入资本创现率", "经营活动现金流净额÷（所有者权益+长期借款+短期借款）"],
            ["权益投资创现率", "经营活动现金流净额÷所有者权益"],
            ["获现率", "经营活动现金流净额÷（净利润+折旧+摊销+利息）"],
        ],
    },
]

# Canonical overrides for the 6 featured cross-chain sample companies
CORE_SIX_META: dict[str, dict[str, Any]] = {
    "688012": {
        "name": "中微公司",
        "full": "中微半导体设备（上海）股份有限公司",
        "chain": "集成电路",
        "seg": "集成电路装备",
        "subSeg": "半导体设备 · 刻蚀/薄膜设备",
        "tier": "行业龙头",
        "region": "上海",
        "board": "科创板",
        "old_folder": "中微公司",
        "new_folder": "中微公司",
        "cross_extra": [],
    },
    "002156": {
        "name": "通富微电",
        "full": "通富微电子股份有限公司",
        "chain": "集成电路",
        "seg": "集成电路封测",
        "subSeg": "集成电路封装测试",
        "tier": "重点骨干",
        "region": "江苏南通",
        "board": "深市主板",
        "old_folder": "通富微电",
        "new_folder": "通富微电",
        "cross_extra": [],
    },
    "300750": {
        "name": "宁德时代",
        "full": "宁德时代新能源科技股份有限公司",
        "chain": "储能",
        "seg": "储能电池本体",
        "subSeg": "动力与储能锂电池",
        "tier": "行业龙头",
        "region": "福建宁德",
        "board": "创业板",
        "old_folder": "宁德时代",
        "new_folder": "宁德时代",
        "cross_extra": ["算力 · 算电协同"],
    },
    "300274": {
        "name": "阳光电源",
        "full": "阳光电源股份有限公司",
        "chain": "储能",
        "seg": "关键电力电子与器件",
        "subSeg": "光伏逆变器与储能系统",
        "tier": "行业龙头",
        "region": "安徽合肥",
        "board": "创业板",
        "old_folder": "阳光电源",
        "new_folder": "阳光电源",
        "cross_extra": ["算力 · 算电协同"],
    },
    "688041": {
        "name": "海光信息",
        "full": "海光信息技术股份有限公司",
        "chain": "算力",
        "seg": "计算芯片与加速卡",
        "subSeg": "CPU / DCU 算力芯片",
        "tier": "L1 核心",
        "region": "天津/北京",
        "board": "科创板",
        "old_folder": "海光信息",
        "new_folder": "海光信息",
        "cross_extra": ["集成电路 · 集成电路设计"],
    },
    "000977": {
        "name": "浪潮信息",
        "full": "浪潮电子信息产业股份有限公司",
        "chain": "算力",
        "seg": "整机与存储系统",
        "subSeg": "AI 服务器与算力整机",
        "tier": "L1 核心",
        "region": "山东济南",
        "board": "深市主板",
        "old_folder": "浪潮信息",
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


def to_num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if math.isnan(value) or math.isinf(value):
            return None
        return float(value)
    text = str(value).strip().replace(",", "")
    if not text or text in {"—", "-", "--", "N/A", "nan"}:
        return None
    try:
        v = float(text)
        return None if (math.isnan(v) or math.isinf(v)) else v
    except ValueError:
        return None


def rnd(value: float | None, digits: int = 4) -> float | None:
    if value is None or math.isnan(value) or math.isinf(value):
        return None
    return round(float(value), digits)


def safe_div(num: float | None, den: float | None, *, require_pos_den: bool = False) -> float | None:
    if num is None or den is None:
        return None
    if require_pos_den and den <= 0:
        return None
    if abs(den) < 1e-12:
        return None
    return num / den


def rel_chg(cur: float | None, prev: float | None) -> float | None:
    if cur is None or prev is None or abs(prev) < 1e-12:
        return None
    return (cur - prev) / abs(prev)


def diff_chg(cur: float | None, prev: float | None) -> float | None:
    if cur is None or prev is None:
        return None
    return cur - prev


def infer_board(code: str, market_hint: str = "") -> str:
    c = clean_str(code)
    m = clean_str(market_hint)
    if c.startswith("688") or c.startswith("689"):
        return "科创板"
    if c.startswith("300") or c.startswith("301"):
        return "创业板"
    if c.startswith("8") or c.startswith("4") or c.startswith("920") or "BJ" in m:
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
        # Prefer shortest clean Chinese stock short name (2-6 chars)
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
    for pat in [
        r"（.*?）",
        r"\(.*?\)",
        r"股份有限公司$",
        r"有限责任公司$",
        r"有限公司$",
        r"集团$",
    ]:
        name = re.sub(pat, "", name)
    return name[:10] if name else clean_str(full_name)


def load_chain_pools() -> tuple[dict[str, Any], dict[str, str], dict[str, str]]:
    """Read real pool totals, segment counts, and credit-code lookup maps from doc/ Excels."""
    # 1. IC pool (4,848)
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

    # 2. Energy storage pool (2,389)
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

    # 3. Compute pool (1,758 / 1,759)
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

    chains = {
        "集成电路": {
            "name": "集成电路产业链",
            "short": "集成电路",
            "en": "SEMICONDUCTOR CHAIN",
            "tagline": "高研发密度与国产替代毛利韧性 · 覆盖设计、装备、材料、制造与封测 6 大环节",
            "poolTotal": sum(ic_segs.values()) or 4848,
            "listedEst": 385,
            "colorVar": "--chart-1",
            "segments": [
                {"name": "集成电路设计", "count": ic_segs.get("集成电路设计", 2056)},
                {"name": "集成电路装备", "count": ic_segs.get("集成电路装备", 1007)},
                {"name": "集成电路材料", "count": ic_segs.get("集成电路材料", 702)},
                {"name": "集成电路配套", "count": ic_segs.get("集成电路配套", 373)},
                {"name": "集成电路制造", "count": ic_segs.get("集成电路制造", 368)},
                {"name": "集成电路封测", "count": ic_segs.get("集成电路封测", 342)},
            ],
        },
        "储能": {
            "name": "储能产业链",
            "short": "储能",
            "en": "ENERGY STORAGE CHAIN",
            "tagline": "出海毛利溢价与高创现现金牛 · 锂电本体、变流器 PCS 与光储系统集成",
            "poolTotal": sum(es_segs.values()) or 2389,
            "listedEst": es_listed or 374,
            "colorVar": "--chart-2",
            "segments": [
                {"name": "电池主材与辅材", "count": es_segs.get("电池主材与辅材", 427)},
                {"name": "储能电池本体", "count": es_segs.get("储能电池本体", 334)},
                {"name": "智能制造装备", "count": es_segs.get("智能制造装备", 320)},
                {"name": "储能系统集成", "count": es_segs.get("储能系统集成", 236)},
                {"name": "关键电力电子与器件", "count": es_segs.get("关键电力电子与器件", 214)},
                {"name": "热管理与安全防护", "count": es_segs.get("热管理与安全防护", 172)},
            ],
        },
        "算力": {
            "name": "算力产业链",
            "short": "算力",
            "en": "AI COMPUTING CHAIN",
            "tagline": "AI 基建高速扩张 · 上游计算芯片高毛利与整机服务器高周转深度分化",
            "poolTotal": sum(ai_segs.values()) or 1758,
            "listedEst": 246,
            "colorVar": "--chart-3",
            "segments": [
                {"name": "网络芯片与光互连", "count": ai_segs.get("网络芯片与光互连", 403)},
                {"name": "机房基础设施", "count": ai_segs.get("机房基础设施", 361)},
                {"name": "算力设施运营", "count": ai_segs.get("算力设施运营", 335)},
                {"name": "集成运维与安全信创", "count": ai_segs.get("集成运维与安全信创", 99)},
                {"name": "整机与存储系统", "count": ai_segs.get("整机与存储系统", 76)},
                {"name": "计算芯片与加速卡", "count": ai_segs.get("计算芯片与加速卡", 42)},
            ],
        },
    }
    return chains, es_by_cc, ai_by_cc


def load_ic_metadata() -> tuple[dict[str, dict[str, str]], dict[str, dict[str, str]]]:
    """Load IC listed company segments/tier/region by credit_code and full name."""
    by_cc: dict[str, dict[str, str]] = {}
    by_name: dict[str, dict[str, str]] = {}
    if IC_LISTED_XLSX.exists():
        wb = openpyxl.load_workbook(IC_LISTED_XLSX, read_only=True, data_only=True)
        ws = wb[wb.sheetnames[0]]
        for i, r in enumerate(ws.iter_rows(values_only=True)):
            if i <= 3 or not r or not r[0]:
                continue
            full = clean_str(r[0])
            cc = clean_str(r[1])
            seg = clean_str(r[2], "集成电路设计")
            sub2 = clean_str(r[3])
            sub3 = clean_str(r[4])
            sub_seg = " · ".join([x for x in (sub2, sub3) if x]) or seg
            branch = clean_str(r[5])
            tier = clean_str(r[6], "上市企业")
            info = {
                "full": full,
                "cc": cc,
                "seg": seg,
                "subSeg": sub_seg,
                "region": clean_region(branch),
                "tier": tier,
            }
            if cc:
                by_cc[cc] = info
            if full:
                by_name[full] = info
        wb.close()
    return by_cc, by_name


def read_five_sheet_workbook(xlsx_path: Path) -> dict[str, Any]:
    """Extract normalized BS, IS, OCF, and Product revenue arrays from a 5-sheet workbook."""
    wb = openpyxl.load_workbook(xlsx_path, data_only=True)

    # --- 1. Balance Sheet ---
    ws_bs = wb["基础报表-资产负债表"]
    bs_note = clean_str(ws_bs.cell(2, 1).value) or (
        "金额单位为亿元。变动按差额÷上期绝对值，资产负债率取比率之差。"
    )
    bs_raw: dict[str, tuple[list[float | None], list[float | None]]] = {}
    for r in range(5, ws_bs.max_row + 1):
        label = clean_str(ws_bs.cell(r, 1).value)
        if not label:
            continue
        if label == "存款":
            label = "存货"
        # Deduplicate repeated 流动负债合计 row (keep first)
        if label in bs_raw:
            continue
        p_vals = [rnd(to_num(ws_bs.cell(r, c).value), 4) for c in (2, 3, 4, 5, 6)]
        c_vals = [rnd(to_num(ws_bs.cell(r, c).value), 4) for c in (8, 9, 10, 11, 12)]
        bs_raw[label] = (p_vals, c_vals)

    bs_p = [bs_raw.get(lbl, ([None] * 5, [None] * 5))[0] for lbl in BS_ROWS]
    bs_c = [bs_raw.get(lbl, ([None] * 5, [None] * 5))[1] for lbl in BS_ROWS]

    # --- 2. Income Statement ---
    ws_is = wb["基础报表-利润表"]
    is_note = clean_str(ws_is.cell(2, 1).value) or "金额单位为亿元。变动幅度＝差额÷上期绝对值。"
    is_raw: dict[str, tuple[list[float | None], list[float | None]]] = {}
    is_alias = {
        "营业总收入": "营业收入",
        "营业总成本": "营业成本",
        "费用": "期间费用",
    }
    for r in range(5, ws_is.max_row + 1):
        raw_lbl = clean_str(ws_is.cell(r, 1).value)
        if not raw_lbl:
            continue
        lbl = is_alias.get(raw_lbl, raw_lbl)
        if lbl in is_raw:
            continue
        p_vals = [rnd(to_num(ws_is.cell(r, c).value), 4) for c in (2, 3, 4, 5, 6)]
        c_vals = [rnd(to_num(ws_is.cell(r, c).value), 4) for c in (8, 9, 10, 11, 12)]
        is_raw[lbl] = (p_vals, c_vals)

    is_p = [is_raw.get(lbl, ([None] * 5, [None] * 5))[0] for lbl, _ in IS_ROWS]
    is_c = [is_raw.get(lbl, ([None] * 5, [None] * 5))[1] for lbl, _ in IS_ROWS]

    # --- 3. Cash Flow Statement (OCF) ---
    ws_cf = wb["基础报表-现金流量表"]
    ocf_c = [None] * 5
    for r in range(5, ws_cf.max_row + 1):
        lbl = clean_str(ws_cf.cell(r, 1).value)
        if lbl in {"经营活动现金净流量", "经营活动产生的现金流量净额"}:
            ocf_c = [rnd(to_num(ws_cf.cell(r, c).value), 4) for c in (8, 9, 10, 11, 12)]
            break

    # --- 4. Product Revenue Breakdown (Sheet 4) ---
    ws_rev = wb["主营业务收入构成"]
    rev_note = clean_str(ws_rev.cell(2, 1).value) or (
        "变动列统一显示为 %，收入、成本及毛利按差额÷上期绝对值计算，占比和毛利率取本期比率减上期比率。"
    )
    rev_prod, unfilled_prod = parse_five_sheet_rev_prod(ws_rev)

    wb.close()
    return {
        "bsNote": bs_note,
        "isNote": is_note,
        "revNote": rev_note,
        "bsP": bs_p,
        "bsC": bs_c,
        "isP": is_p,
        "isC": is_c,
        "ocfC": ocf_c,
        "revProd": rev_prod,
        "unfilledProd": unfilled_prod,
    }


def parse_five_sheet_rev_prod(ws: Any) -> tuple[list[dict[str, Any]], list[str]]:
    """Parse Sheet 4 (主营业务收入构成) of the 5-sheet workbook (2 stacked blocks)."""
    # Find upper block (营业收入 / 营业成本 / 收入占比) and lower block (毛利 / 毛利率 / 毛利贡献占比)
    top_start = None
    bot_start = None
    for r in range(1, ws.max_row + 1):
        c1 = clean_str(ws.cell(r, 1).value)
        c2 = clean_str(ws.cell(r, 2).value)
        if c1 == "按产品线分类" and "营业收入" in c2:
            top_start = r + 2
        elif c1 == "按产品线分类" and "毛利" in c2:
            bot_start = r + 2

    if top_start is None:
        return [], []

    top_end = (bot_start - 2) if bot_start else ws.max_row + 1

    # Detect exact 5-col groups [c23, c24, c24chg, c25, c25chg] keyed by block title row
    def find_named_groups(title_row: int, header_row: int) -> dict[str, list[int]]:
        named: dict[str, list[int]] = {}
        col = 2
        while col <= ws.max_column:
            h = clean_str(ws.cell(header_row, col).value)
            if h == "2023年":
                t = clean_str(ws.cell(title_row, col).value)
                cols = [col, col + 1, col + 2, col + 3, col + 4]
                if "营业收入" in t:
                    named["r"] = cols
                elif "收入占比" in t:
                    named["rs"] = cols
                elif "营业成本" in t:
                    named["c"] = cols
                elif "毛利率" in t:
                    named["gm"] = cols
                elif "毛利贡献" in t:
                    named["gs"] = cols
                elif "毛利" in t:
                    named["g"] = cols
                col += 5
            else:
                col += 1
        return named

    top_groups = find_named_groups(top_start - 2, top_start - 1)
    bot_groups = find_named_groups(bot_start - 2, bot_start - 1) if bot_start else {}

    by_label: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    unfilled: list[str] = []

    def read_5(row_idx: int, cols: list[int] | None) -> list[float | None]:
        if not cols:
            return [None] * 5
        return [rnd(to_num(ws.cell(row_idx, c).value), 4) for c in cols]

    for r in range(top_start, top_end):
        lbl = clean_str(ws.cell(r, 1).value)
        if not lbl or lbl in {"合计", "总计", "小计", "按产品线分类"}:
            continue
        r_arr = read_5(r, top_groups.get("r"))
        rs_arr = read_5(r, top_groups.get("rs"))
        c_arr = read_5(r, top_groups.get("c"))
        if lbl not in by_label:
            by_label[lbl] = {
                "l": lbl,
                "r": r_arr,
                "rs": rs_arr,
                "c": c_arr,
                "g": [None] * 5,
                "gm": [None] * 5,
                "gs": [None] * 5,
            }
            order.append(lbl)

    if bot_start:
        for r in range(bot_start, ws.max_row + 1):
            lbl = clean_str(ws.cell(r, 1).value)
            if not lbl or lbl in {"合计", "总计", "小计", "按产品线分类"}:
                continue
            g_arr = read_5(r, bot_groups.get("g"))
            gm_arr = read_5(r, bot_groups.get("gm"))
            gs_arr = read_5(r, bot_groups.get("gs"))
            if lbl not in by_label:
                by_label[lbl] = {
                    "l": lbl,
                    "r": [None] * 5,
                    "rs": [None] * 5,
                    "c": [None] * 5,
                    "g": g_arr,
                    "gm": gm_arr,
                    "gs": gs_arr,
                }
                order.append(lbl)
            else:
                by_label[lbl]["g"] = g_arr
                by_label[lbl]["gm"] = gm_arr
                by_label[lbl]["gs"] = gs_arr

    filled: list[dict[str, Any]] = []
    for lbl in order:
        item = by_label[lbl]
        has_num = any(
            item[k][yi] is not None for k in ("r", "c", "g") for yi in (0, 1, 3)
        )
        if has_num:
            # Backfill missing gross profit & gross margin if r & c exist
            for yi in (0, 1, 3):
                rv, cv = item["r"][yi], item["c"][yi]
                if item["g"][yi] is None and rv is not None and cv is not None:
                    item["g"][yi] = rnd(rv - cv, 4)
                if item["gm"][yi] is None and item["g"][yi] is not None and rv:
                    item["gm"][yi] = rnd(item["g"][yi] / rv, 4)
            for yi, prev_yi, chg_yi in ((1, 0, 2), (3, 1, 4)):
                if item["gm"][chg_yi] is None:
                    item["gm"][chg_yi] = rnd(diff_chg(item["gm"][yi], item["gm"][prev_yi]), 4)
                if item["r"][chg_yi] is None:
                    item["r"][chg_yi] = rnd(rel_chg(item["r"][yi], item["r"][prev_yi]), 4)
                if item["rs"][chg_yi] is None:
                    item["rs"][chg_yi] = rnd(diff_chg(item["rs"][yi], item["rs"][prev_yi]), 4)
                if item["gs"][chg_yi] is None:
                    item["gs"][chg_yi] = rnd(diff_chg(item["gs"][yi], item["gs"][prev_yi]), 4)
            filled.append(item)
        else:
            unfilled.append(lbl)

    return filled, unfilled


def extract_dim_from_evidence(
    facts: dict[str, Any], dim: str, total_rev: dict[str, float | None], total_gp: dict[str, float | None]
) -> list[dict[str, Any]]:
    """Build revProd or revReg items from evidence facts['{yr}|consolidated|{dim}|{label}/{measure}']."""
    years = ["2023", "2024", "2025"]
    by_label: dict[str, dict[str, dict[str, float | None]]] = {}
    order: list[str] = []

    for k, entry in facts.items():
        parts = k.split("|")
        if len(parts) != 4:
            continue
        yr, scope, cat, tail = parts
        if yr not in years or scope != "consolidated" or cat != dim:
            continue
        if "/" not in tail:
            continue
        lbl, measure = tail.rsplit("/", 1)
        if measure not in {"revenue", "cost"}:
            continue
        lbl = clean_str(lbl)
        if not lbl or lbl in {"合计", "总计", "小计"}:
            continue
        val = to_num(entry.get("value") if isinstance(entry, dict) else entry)
        if val is None:
            continue
        unit = clean_str(entry.get("unit") if isinstance(entry, dict) else "元")
        val_yi = val / 1e8 if unit == "元" else val / 1e4 if unit == "万元" else val
        if lbl not in by_label:
            by_label[lbl] = {y: {"r": None, "c": None} for y in years}
            order.append(lbl)
        by_label[lbl][yr]["r" if measure == "revenue" else "c"] = val_yi

    # Compute per-year sums as fallback denominator when total_rev is missing
    sum_r = {y: sum(v[y]["r"] for v in by_label.values() if v[y]["r"] is not None) for y in years}
    sum_g = {
        y: sum(
            (v[y]["r"] - v[y]["c"])
            for v in by_label.values()
            if v[y]["r"] is not None and v[y]["c"] is not None
        )
        for y in years
    }

    items: list[dict[str, Any]] = []
    for lbl in order:
        rec = by_label[lbl]
        if not any(rec[y]["r"] is not None for y in years):
            continue
        r23, r24, r25 = rec["2023"]["r"], rec["2024"]["r"], rec["2025"]["r"]
        c23, c24, c25 = rec["2023"]["c"], rec["2024"]["c"], rec["2025"]["c"]
        g23 = (r23 - c23) if (r23 is not None and c23 is not None) else None
        g24 = (r24 - c24) if (r24 is not None and c24 is not None) else None
        g25 = (r25 - c25) if (r25 is not None and c25 is not None) else None

        den_r = {y: (total_rev.get(y) or sum_r[y] or None) for y in years}
        den_g = {y: (total_gp.get(y) or sum_g[y] or None) for y in years}

        rs23 = safe_div(r23, den_r["2023"])
        rs24 = safe_div(r24, den_r["2024"])
        rs25 = safe_div(r25, den_r["2025"])

        gm23 = safe_div(g23, r23)
        gm24 = safe_div(g24, r24)
        gm25 = safe_div(g25, r25)

        gs23 = safe_div(g23, den_g["2023"])
        gs24 = safe_div(g24, den_g["2024"])
        gs25 = safe_div(g25, den_g["2025"])

        items.append(
            {
                "l": lbl,
                "r": [rnd(r23), rnd(r24), rnd(rel_chg(r24, r23)), rnd(r25), rnd(rel_chg(r25, r24))],
                "rs": [rnd(rs23), rnd(rs24), rnd(diff_chg(rs24, rs23)), rnd(rs25), rnd(diff_chg(rs25, rs24))],
                "c": [rnd(c23), rnd(c24), rnd(rel_chg(c24, c23)), rnd(c25), rnd(rel_chg(c25, c24))],
                "g": [rnd(g23), rnd(g24), rnd(rel_chg(g24, g23)), rnd(g25), rnd(rel_chg(g25, g24))],
                "gm": [rnd(gm23), rnd(gm24), rnd(diff_chg(gm24, gm23)), rnd(gm25), rnd(diff_chg(gm25, gm24))],
                "gs": [rnd(gs23), rnd(gs24), rnd(diff_chg(gs24, gs23)), rnd(gs25), rnd(diff_chg(gs25, gs24))],
            }
        )

    # Sort descending by 2025 revenue (fallback 2024, 2023)
    items.sort(key=lambda x: -(x["r"][3] or x["r"][1] or x["r"][0] or 0.0))
    return items


def read_fact_yi(facts: dict[str, Any], year: str, name: str, cat: str = "facts") -> float | None:
    entry = facts.get(f"{year}|consolidated|{cat}|{name}")
    if entry is None:
        return None
    val = to_num(entry.get("value") if isinstance(entry, dict) else entry)
    if val is None:
        return None
    unit = clean_str(entry.get("unit") if isinstance(entry, dict) else "元")
    if unit == "元":
        return val / 1e8
    if unit == "万元":
        return val / 1e4
    return val


def compute_dupont_and_pa(
    bs_c: list[list[float | None]],
    is_c: list[list[float | None]],
    ocf_c: list[float | None],
    facts: dict[str, Any],
) -> tuple[list[list[float | None]], list[list[list[float | None]]]]:
    """Compute exact 8-row DuPont + 5-section 26-metric quality matrix for 2023/2024/2025."""
    years = ["2023", "2024", "2025"]
    y_idx_map = {"2023": 0, "2024": 1, "2025": 3}

    # Helper to fetch balance sheet / income statement / evidence metric for a year
    def bs_val(row_i: int, yr: str, fact_name: str) -> float | None:
        v = bs_c[row_i][y_idx_map[yr]]
        if v is not None:
            return v
        return read_fact_yi(facts, yr, fact_name)

    def is_val(row_i: int, yr: str, fact_name: str) -> float | None:
        v = is_c[row_i][y_idx_map[yr]]
        if v is not None:
            return v
        return read_fact_yi(facts, yr, fact_name)

    def prev_bs(row_i: int, yr: str, fact_name: str) -> float | None:
        p = read_fact_yi(facts, yr, fact_name, "previous")
        if p is not None:
            return p
        if yr == "2024":
            return bs_val(row_i, "2023", fact_name)
        if yr == "2025":
            return bs_val(row_i, "2024", fact_name)
        return None

    def avg_bs(row_i: int, yr: str, fact_name: str) -> float | None:
        cur = bs_val(row_i, yr, fact_name)
        prv = prev_bs(row_i, yr, fact_name)
        if cur is not None and prv is not None:
            return (cur + prv) / 2.0
        return None

    def parent_eq(yr: str) -> float | None:
        v = read_fact_yi(facts, yr, "parent_equity")
        if v is not None:
            return v
        return bs_val(1, yr, "net_assets")

    def avg_parent_eq(yr: str) -> float | None:
        cur = parent_eq(yr)
        prv = read_fact_yi(facts, yr, "parent_equity", "previous")
        if prv is None:
            if yr == "2024":
                prv = parent_eq("2023")
            elif yr == "2025":
                prv = parent_eq("2024")
        if cur is not None and prv is not None:
            return (cur + prv) / 2.0
        return None

    def make_5(vals3: list[float | None], is_pct_diff: bool) -> list[float | None]:
        v23, v24, v25 = vals3
        c24 = diff_chg(v24, v23) if is_pct_diff else rel_chg(v24, v23)
        c25 = diff_chg(v25, v24) if is_pct_diff else rel_chg(v25, v24)
        return [rnd(v23), rnd(v24), rnd(c24), rnd(v25), rnd(c25)]

    # Per-year derived inputs
    per_y: dict[str, dict[str, float | None]] = {}
    for yr in years:
        yi = y_idx_map[yr]
        rev = is_val(0, yr, "revenue")
        cost = is_val(1, yr, "cost_of_revenue")
        gp = is_val(2, yr, "gross_profit")
        if gp is None and rev is not None and cost is not None:
            gp = rev - cost
        taxes = is_val(4, yr, "taxes")
        sell = is_val(5, yr, "selling_expenses")
        admin = is_val(6, yr, "administrative_expenses")
        rd = is_val(7, yr, "rd_expenses")
        fin = is_val(8, yr, "finance_expenses")
        int_exp = is_val(9, yr, "interest_expense")
        period_exp = is_c[3][yi]
        if period_exp is None:
            exp_parts = [x for x in (sell, admin, rd, fin) if x is not None]
            period_exp = sum(exp_parts) if exp_parts else None
        pretax = is_val(22, yr, "pretax")
        tax = is_val(23, yr, "tax")
        np_tot = is_val(24, yr, "net_profit")
        np_par = is_val(25, yr, "parent_profit")
        ebit = (pretax + (fin or 0.0)) if (pretax is not None and fin is not None) else pretax

        ta = bs_val(0, yr, "total_assets")
        eq = bs_val(1, yr, "net_assets")
        tl = read_fact_yi(facts, yr, "total_liabilities")
        if tl is None and ta is not None and eq is not None:
            tl = ta - eq
        dr = bs_c[2][yi]
        if dr is None:
            dr = safe_div(tl, ta, require_pos_den=True)

        ca = bs_val(3, yr, "current_assets_total")
        cl = bs_val(15, yr, "current_liabilities_total")
        stb = bs_val(16, yr, "short_term_borrowings")
        ltb = bs_val(20, yr, "long_term_borrowings")
        cp_ncl = read_fact_yi(facts, yr, "current_portion_noncurrent_liabilities")
        bonds = read_fact_yi(facts, yr, "bonds_payable")

        avg_ta = avg_bs(0, yr, "total_assets")
        avg_eq = avg_bs(1, yr, "net_assets")
        avg_peq = avg_parent_eq(yr)
        avg_ca = avg_bs(3, yr, "current_assets_total")
        avg_ar = avg_bs(6, yr, "accounts_receivable")
        avg_inv = avg_bs(9, yr, "inventory")
        avg_fa = avg_bs(12, yr, "fixed_assets")

        ocf = ocf_c[yi]
        if ocf is None:
            ocf = read_fact_yi(facts, yr, "cashflow_operating")

        depr = read_fact_yi(facts, yr, "depreciation")
        amort = read_fact_yi(facts, yr, "amortization")

        # Debt ratio (有息负债占负债比): only compute when at least one debt item exists
        debt_items = [x for x in (stb, cp_ncl, ltb, bonds) if x is not None]
        debt_ratio = safe_div(sum(debt_items), tl, require_pos_den=True) if debt_items else None

        # Invested capital cash return: eq + ltb + stb (when ltb or stb present, treat other as 0)
        ic_denom = None
        if eq is not None and (ltb is not None or stb is not None):
            ic_denom = eq + (ltb or 0.0) + (stb or 0.0)

        # Cash capture ratio (获现率): ocf / (np + depr + amort + int_exp)
        ebitda_like = None
        if np_tot is not None and (depr is not None or amort is not None):
            ebitda_like = np_tot + (depr or 0.0) + (amort or 0.0) + (int_exp or 0.0)

        per_y[yr] = {
            "roe_par": safe_div(np_par, avg_peq, require_pos_den=True),
            "nm_par": safe_div(np_par, rev, require_pos_den=True),
            "ato": safe_div(rev, avg_ta, require_pos_den=True),
            "em_par": safe_div(avg_ta, avg_peq, require_pos_den=True),
            "roe_tot": safe_div(np_tot, avg_eq, require_pos_den=True),
            "nm_tot": safe_div(np_tot, rev, require_pos_den=True),
            "em_tot": safe_div(avg_ta, avg_eq, require_pos_den=True),
            "ebit_m": safe_div(ebit, rev, require_pos_den=True),
            "gm": safe_div(gp, rev, require_pos_den=True),
            "etr": safe_div(tax, pretax, require_pos_den=True),
            "tax_r": safe_div(taxes, rev, require_pos_den=True),
            "fin_r": safe_div(fin, rev, require_pos_den=True),
            "sell_r": safe_div(sell, rev, require_pos_den=True),
            "admin_r": safe_div(admin, rev, require_pos_den=True),
            "rd_r": safe_div(rd, rev, require_pos_den=True),
            "exp_r": safe_div(period_exp, rev, require_pos_den=True),
            "dr": dr,
            "cr": safe_div(ca, cl, require_pos_den=True),
            "debt_r": debt_ratio,
            "int_burden": safe_div(pretax, ebit) if (ebit is not None and abs(ebit) > 1e-6) else None,
            "int_cov": safe_div(ebit, int_exp, require_pos_den=True),
            "cato": safe_div(rev, avg_ca, require_pos_den=True),
            "arto": safe_div(rev, avg_ar, require_pos_den=True),
            "invto": safe_div(cost, avg_inv, require_pos_den=True),
            "fato": safe_div(rev, avg_fa, require_pos_den=True),
            "cash_np": safe_div(ocf, np_tot) if (np_tot is not None and abs(np_tot) > 1e-6) else None,
            "cash_rev": safe_div(ocf, rev, require_pos_den=True),
            "cash_ta": safe_div(ocf, ta, require_pos_den=True),
            "cash_ic": safe_div(ocf, ic_denom, require_pos_den=True),
            "cash_eq": safe_div(ocf, eq, require_pos_den=True),
            "cash_cap": safe_div(ocf, ebitda_like) if (ebitda_like is not None and abs(ebitda_like) > 1e-6) else None,
        }

    def series(key: str, is_pct: bool) -> list[float | None]:
        return make_5([per_y[y][key] for y in years], is_pct)

    dp = [
        series("roe_par", True),
        series("nm_par", True),
        series("ato", False),
        series("em_par", False),
        series("roe_tot", True),
        series("nm_tot", True),
        series("ato", False),
        series("em_tot", False),
    ]

    pa = [
        [
            series("nm_tot", True),
            series("ebit_m", True),
            series("gm", True),
            series("etr", True),
            series("tax_r", True),
        ],
        [
            series("fin_r", True),
            series("sell_r", True),
            series("admin_r", True),
            series("rd_r", True),
            series("exp_r", True),
        ],
        [
            series("em_tot", False),
            series("dr", True),
            series("cr", False),
            series("debt_r", True),
            series("int_burden", True),
            series("int_cov", False),
        ],
        [
            series("ato", False),
            series("cato", False),
            series("arto", False),
            series("invto", False),
            series("fato", False),
        ],
        [
            series("cash_np", False),
            series("cash_rev", True),
            series("cash_ta", True),
            series("cash_ic", True),
            series("cash_eq", True),
            series("cash_cap", False),
        ],
    ]

    return dp, pa


def read_seven_sheet_supplement(old_folder: str) -> dict[str, Any]:
    """Read pre-verified 利润分析 (dp, pa, paNote) & 分地区 (revReg) from the 6-sample 7-sheet Excel."""
    matches = sorted(glob.glob(str(SIX_OLD_DIR / old_folder / "*.xlsx")))
    if not matches:
        return {}
    wb = openpyxl.load_workbook(matches[0], data_only=True)
    out: dict[str, Any] = {}

    if "利润分析" in wb.sheetnames:
        ws = wb["利润分析"]
        out["paNote"] = clean_str(ws.cell(2, 1).value)
        dp: list[list[float | None]] = []
        for r in range(4, 12):
            dp.append([rnd(to_num(ws.cell(r, c).value), 4) for c in (4, 5, 6, 7, 8)])
        out["dp"] = dp

        sec_ranges = [(14, 18), (20, 24), (26, 31), (33, 37), (39, 44)]
        pa: list[list[list[float | None]]] = []
        for r_start, r_end in sec_ranges:
            sec_rows: list[list[float | None]] = []
            for r in range(r_start, r_end + 1):
                sec_rows.append([rnd(to_num(ws.cell(r, c).value), 4) for c in (3, 4, 5, 6, 7)])
            pa.append(sec_rows)
        out["pa"] = pa

    # Extract 分地区 from 7-sheet 主营业务收入构成
    if "主营业务收入构成" in wb.sheetnames:
        ws = wb["主营业务收入构成"]
        reg_top = None
        reg_bot = None
        for r in range(1, ws.max_row + 1):
            c1 = clean_str(ws.cell(r, 1).value)
            c2 = clean_str(ws.cell(r, 2).value)
            if c1 == "按地区分类" and "营业收入" in c2:
                reg_top = r + 2
            elif c1 == "按地区分类" and "毛利" in c2:
                reg_bot = r + 2

        if reg_top:
            def find_groups(hrow: int) -> list[list[int]]:
                gs: list[list[int]] = []
                col = 2
                while col <= ws.max_column:
                    if clean_str(ws.cell(hrow, col).value) == "2023年":
                        gs.append([col, col + 1, col + 2, col + 3, col + 4])
                        col += 5
                    else:
                        col += 1
                return gs

            tg = find_groups(reg_top - 1)
            bg = find_groups(reg_bot - 1) if reg_bot else []
            reg_end = (reg_bot - 2) if reg_bot else ws.max_row + 1
            reg_map: dict[str, dict[str, Any]] = {}
            reg_order: list[str] = []

            def r5(r_i: int, cols: list[int] | None) -> list[float | None]:
                if not cols:
                    return [None] * 5
                return [rnd(to_num(ws.cell(r_i, c).value), 4) for c in cols]

            for r in range(reg_top, reg_end):
                lbl = clean_str(ws.cell(r, 1).value)
                if not lbl or lbl in {"合计", "总计", "按地区分类"}:
                    continue
                r_arr = r5(r, tg[0] if len(tg) > 0 else None)
                rs_arr = r5(r, tg[1] if len(tg) > 1 else None)
                c_arr = r5(r, tg[2] if len(tg) > 2 else None)
                if any(x is not None for x in (r_arr[0], r_arr[1], r_arr[3])):
                    reg_map[lbl] = {
                        "l": lbl,
                        "r": r_arr,
                        "rs": rs_arr,
                        "c": c_arr,
                        "g": [None] * 5,
                        "gm": [None] * 5,
                        "gs": [None] * 5,
                    }
                    reg_order.append(lbl)

            if reg_bot:
                for r in range(reg_bot, ws.max_row + 1):
                    lbl = clean_str(ws.cell(r, 1).value)
                    if lbl in reg_map:
                        reg_map[lbl]["g"] = r5(r, bg[0] if len(bg) > 0 else None)
                        reg_map[lbl]["gm"] = r5(r, bg[1] if len(bg) > 1 else None)
                        reg_map[lbl]["gs"] = r5(r, bg[2] if len(bg) > 2 else None)

            if reg_order:
                out["revReg"] = [reg_map[l] for l in reg_order]

    wb.close()
    return out


def build_kpi_summary(
    bs_c: list[list[float | None]],
    is_c: list[list[float | None]],
    ocf_c: list[float | None],
    dp: list[list[float | None]],
    pa: list[list[list[float | None]]],
) -> dict[str, float | None]:
    """Pre-compute exact 9 Overview Metrics + Peer Comparison metrics for index.json."""
    ta24, ta25, ta_yoy = bs_c[0][1], bs_c[0][3], bs_c[0][4]
    eq23, eq24, eq25 = bs_c[1][0], bs_c[1][1], bs_c[1][3]
    tl24 = rnd(ta24 - eq24, 4) if (ta24 is not None and eq24 is not None) else None
    tl25 = rnd(ta25 - eq25, 4) if (ta25 is not None and eq25 is not None) else None

    rev23, rev24, rev25, rev_yoy = is_c[0][0], is_c[0][1], is_c[0][3], is_c[0][4]
    gp24, gp25 = is_c[2][1], is_c[2][3]
    np24, np25, np_yoy = is_c[24][1], is_c[24][3], is_c[24][4]
    pnp25, pnp_yoy = is_c[25][3], is_c[25][4]

    nm24, nm25, nm_chg = pa[0][0][1], pa[0][0][3], pa[0][0][4]
    gm24, gm25, gm_chg = pa[0][2][1], pa[0][2][3], pa[0][2][4]
    dr24, dr25, dr_chg = bs_c[2][1], bs_c[2][3], bs_c[2][4]

    # Full-scope ROE (exclude invalid denominator where avg net assets <= 0)
    avg_eq24 = ((eq23 + eq24) / 2.0) if (eq23 is not None and eq24 is not None) else None
    avg_eq25 = ((eq24 + eq25) / 2.0) if (eq24 is not None and eq25 is not None) else None
    roe24 = dp[4][1] if (avg_eq24 is None or avg_eq24 > 0) else None
    roe25 = dp[4][3] if (avg_eq25 is None or avg_eq25 > 0) else None
    roe_chg = rnd(diff_chg(roe25, roe24), 4) if (roe25 is not None and roe24 is not None) else dp[4][4]

    return {
        "rev23": rev23,
        "rev24": rev24,
        "rev25": rev25,
        "revYoy": rev_yoy,
        "gp24": gp24,
        "gp25": gp25,
        "np24": np24,
        "np25": np25,
        "npYoy": np_yoy,
        "parentNp25": pnp25,
        "parentNpYoy": pnp_yoy,
        "nm24": nm24,
        "nm25": nm25,
        "nmChg": nm_chg,
        "gm24": gm24,
        "gm25": gm25,
        "gmChg": gm_chg,
        "ta24": ta24,
        "ta25": ta25,
        "taYoy": ta_yoy,
        "eq23": eq23,
        "eq24": eq24,
        "eq25": eq25,
        "tl24": tl24,
        "tl25": tl25,
        "dr24": dr24,
        "dr25": dr25,
        "drChg": dr_chg,
        "roe24": roe24,
        "roe25": roe25,
        "roeChg": roe_chg,
        "parentRoe25": dp[0][3],
        "parentRoeChg": dp[0][4],
        "ocf24": ocf_c[1],
        "ocf25": ocf_c[3],
        "ocfYoy": ocf_c[4],
        "coreOp25": is_c[11][3],
        "rdRate25": pa[1][3][3],
        "assetTurnover25": dp[6][3],
        "cashCov25": pa[4][0][3],
    }


def load_evidence(path: Path) -> dict[str, Any]:
    if path.suffix == ".gz":
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def process_company(
    xlsx_path: Path,
    ev_path: Path | None,
    ic_by_cc: dict[str, dict[str, str]],
    ic_by_name: dict[str, dict[str, str]],
    es_by_cc: dict[str, str],
    ai_by_cc: dict[str, str],
    core_override: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build (index_entry, detail_payload) for one listed company."""
    ev = load_evidence(ev_path) if (ev_path and ev_path.exists()) else {}
    comp_ev = ev.get("company") or {}
    src_list = ev.get("source_list") or {}
    facts = ev.get("facts") or {}

    raw_code = clean_str(comp_ev.get("code"))
    if not raw_code:
        m = re.search(r"(\d{6})", xlsx_path.name)
        raw_code = m.group(1) if m else xlsx_path.stem
    code = raw_code.split(".")[0]
    cc = clean_str(comp_ev.get("credit_code") or src_list.get("credit_code"))
    full_name = clean_str(comp_ev.get("name"))
    aliases = comp_ev.get("aliases") if isinstance(comp_ev.get("aliases"), list) else []
    exchange = clean_str(comp_ev.get("exchange"))

    wb_data = read_five_sheet_workbook(xlsx_path)

    # Metadata resolution
    ic_meta = ic_by_cc.get(cc) or ic_by_name.get(full_name) or {}
    if core_override:
        name = clean_str(core_override["name"])
        full = clean_str(core_override["full"])
        chain = clean_str(core_override["chain"])
        seg = clean_str(core_override["seg"])
        sub_seg = clean_str(core_override["subSeg"])
        tier = clean_str(core_override["tier"])
        region = clean_str(core_override["region"])
        board = clean_str(core_override["board"])
    else:
        full = clean_str(ic_meta.get("full") or full_name)
        name = short_company_name(full, aliases)
        chain = "集成电路"
        seg = clean_str(ic_meta.get("seg"), "集成电路设计")
        sub_seg = clean_str(ic_meta.get("subSeg"), seg)
        tier = clean_str(ic_meta.get("tier"), "上市企业")
        region = clean_str(ic_meta.get("region"), "中国")
        board = infer_board(code, exchange)

    # Cross-chain tags (real overlaps from doc/ Excels + canonical core extras)
    cross: list[str] = []
    if core_override and core_override.get("cross_extra"):
        for tag in core_override["cross_extra"]:
            if tag not in cross:
                cross.append(clean_str(tag))
    if cc:
        if chain != "储能" and cc in es_by_cc:
            tag = f"储能 · {es_by_cc[cc]}"
            if not any(x.startswith("储能") for x in cross):
                cross.append(tag)
        if chain != "算力" and cc in ai_by_cc:
            tag = f"算力 · {ai_by_cc[cc]}"
            if not any(x.startswith("算力") for x in cross):
                cross.append(tag)

    # Supplement product / region breakdown from evidence facts
    total_rev = {
        "2023": wb_data["isC"][0][0],
        "2024": wb_data["isC"][0][1],
        "2025": wb_data["isC"][0][3],
    }
    total_gp = {
        "2023": wb_data["isC"][2][0],
        "2024": wb_data["isC"][2][1],
        "2025": wb_data["isC"][2][3],
    }

    rev_prod = wb_data["revProd"]
    if not rev_prod and facts:
        rev_prod = extract_dim_from_evidence(facts, "product", total_rev, total_gp)

    rev_reg = extract_dim_from_evidence(facts, "region", total_rev, total_gp) if facts else []

    # DuPont & 26 Quality Indicators
    dp, pa = compute_dupont_and_pa(wb_data["bsC"], wb_data["isC"], wb_data["ocfC"], facts)
    pa_note = (
        "变动列统一显示为 %。百分比指标取本期比率减上期比率，倍数及周转次数按差额÷上期绝对值计算。"
        "比率差显示 2.00pp 表示上升 2 个百分点。"
    )

    # For the 6 featured samples, merge pre-verified 7-sheet 利润分析 & 分地区 (matches design screens)
    if core_override and core_override.get("old_folder"):
        supp = read_seven_sheet_supplement(core_override["old_folder"])
        if supp.get("dp"):
            dp = supp["dp"]
        if supp.get("pa"):
            pa = supp["pa"]
        if supp.get("paNote"):
            pa_note = supp["paNote"]
        if supp.get("revReg") and not rev_reg:
            rev_reg = supp["revReg"]

    kpi = build_kpi_summary(wb_data["bsC"], wb_data["isC"], wb_data["ocfC"], dp, pa)

    index_entry = {
        "id": code,
        "name": name,
        "full": full,
        "chain": chain,
        "seg": seg,
        "subSeg": sub_seg,
        "tier": tier,
        "region": region,
        "board": board,
        "cross": cross,
        "kpi": kpi,
    }

    detail_payload = {
        "id": code,
        "name": name,
        "full": full,
        "chain": chain,
        "seg": seg,
        "subSeg": sub_seg,
        "tier": tier,
        "region": region,
        "board": board,
        "cross": cross,
        "bsNote": wb_data["bsNote"],
        "isNote": wb_data["isNote"],
        "revNote": wb_data["revNote"],
        "paNote": pa_note,
        "bsP": wb_data["bsP"],
        "bsC": wb_data["bsC"],
        "isP": wb_data["isP"],
        "isC": wb_data["isC"],
        "ocfC": wb_data["ocfC"],
        "revProd": rev_prod,
        "revReg": rev_reg,
        "unfilledProd": wb_data["unfilledProd"],
        "dp": dp,
        "pa": pa,
        "kpi": kpi,
    }
    return index_entry, detail_payload


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    COMP_OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Clean stale company JSONs
    for old_json in COMP_OUT_DIR.glob("*.json"):
        old_json.unlink()

    chains, es_by_cc, ai_by_cc = load_chain_pools()
    ic_by_cc, ic_by_name = load_ic_metadata()

    entries_by_id: dict[str, dict[str, Any]] = {}
    errors: list[str] = []

    # 1. Process all 385 IC listed company directories
    ic_dirs = sorted(p for p in IC_DIR.iterdir() if p.is_dir())
    for d in ic_dirs:
        xlsxs = sorted(d.glob("*_财报分析.xlsx"))
        if not xlsxs:
            continue
        ev_gz = sorted(d.glob("取数依据.json.gz"))
        ev_path = ev_gz[0] if ev_gz else None

        m = re.search(r"(\d{6})", xlsxs[0].name)
        code = m.group(1) if m else ""
        override = CORE_SIX_META.get(code)
        try:
            idx_entry, detail = process_company(
                xlsxs[0], ev_path, ic_by_cc, ic_by_name, es_by_cc, ai_by_cc, override
            )
            entries_by_id[idx_entry["id"]] = idx_entry
            with open(COMP_OUT_DIR / f"{idx_entry['id']}.json", "w", encoding="utf-8") as fh:
                json.dump(detail, fh, ensure_ascii=False, separators=(",", ":"))
        except Exception as exc:  # pragma: no cover
            errors.append(f"{d.name}: {exc}")

    # 2. Process non-IC core sample companies (宁德时代, 阳光电源, 浪潮信息) from recalculated 5-sheet dir
    for code, meta in CORE_SIX_META.items():
        if code in entries_by_id:
            continue
        folder = SIX_NEW_DIR / meta["new_folder"]
        xlsxs = sorted(folder.glob("*.xlsx"))
        ev_json = folder / "取数依据.json"
        if not xlsxs:
            errors.append(f"Missing workbook for core sample {code}")
            continue
        try:
            idx_entry, detail = process_company(
                xlsxs[0],
                ev_json if ev_json.exists() else None,
                ic_by_cc,
                ic_by_name,
                es_by_cc,
                ai_by_cc,
                meta,
            )
            entries_by_id[idx_entry["id"]] = idx_entry
            with open(COMP_OUT_DIR / f"{idx_entry['id']}.json", "w", encoding="utf-8") as fh:
                json.dump(detail, fh, ensure_ascii=False, separators=(",", ":"))
        except Exception as exc:  # pragma: no cover
            errors.append(f"Core {code}: {exc}")

    # Sort index companies by 2025 revenue descending
    companies = sorted(
        entries_by_id.values(),
        key=lambda c: -(c["kpi"].get("rev25") if c["kpi"].get("rev25") is not None else -1e9),
    )

    index_payload = {
        "version": "2.0",
        "generatedNote": "2023—2025完整年报数据，已按v2.0规范校准毛利率及全口径/归母口径指标",
        "schema": {
            "bs_rows": BS_ROWS,
            "is_rows": IS_ROWS,
            "dp_rows": DP_ROWS,
            "pa_secs": PA_SECS,
        },
        "chains": chains,
        "plannedChains": ["低空经济产业链", "生物医药产业链", "人形机器人产业链", "商业航天产业链"],
        "companies": companies,
    }

    with open(OUT_DIR / "index.json", "w", encoding="utf-8") as fh:
        json.dump(index_payload, fh, ensure_ascii=False, separators=(",", ":"))

    # Verification summary
    by_chain = Counter(c["chain"] for c in companies)
    cross_counts = {
        ch: sum(1 for c in companies if c["chain"] != ch and any(x.startswith(ch) for x in c["cross"]))
        for ch in chains
    }
    print(f"Built {len(companies)} companies into {OUT_DIR}")
    print(f"  Primary by chain: {dict(by_chain)}")
    print(f"  Cross-chain peers: {cross_counts}")
    print(f"  Errors: {len(errors)}")
    for e in errors[:10]:
        print("   ERR:", e)

    # Spot-check 6 core samples
    print("\nSpot-check 6 core samples:")
    for cid in ("688012", "002156", "300750", "300274", "688041", "000977"):
        c = entries_by_id.get(cid)
        if not c:
            print(f"  MISSING {cid}")
            continue
        k = c["kpi"]
        print(
            f"  {c['name']}({cid}) [{c['chain']}·{c['seg']}] cross={c['cross']} "
            f"rev25={k['rev25']} np25={k['np25']} gm25={k['gm25']} roe25={k['roe25']} ocf25={k['ocf25']}"
        )


if __name__ == "__main__":
    main()
