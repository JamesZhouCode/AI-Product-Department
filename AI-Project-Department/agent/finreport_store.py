"""产业链财报模块 · SQLite 持久层（纯 Python 标准库，严格遵循数据库开发标准 v1.0）。

特性：
- 严格对齐 doc/基础分析表20261201.xlsx 五页宽表（fr_balance_sheet / fr_income_statement /
  fr_cash_flow / fr_revenue_composition / fr_reconciliation_check）；
- 受控物化 KPI 汇总表（fr_company_period_kpi）+ FTS5 全文检索（fr_company_fts）+ Schema 版本迁移；
- 每线程独立 SQLite 连接（threading.local）发挥 WAL 并发读，写事务显式 BEGIN IMMEDIATE；
- 零 SELECT *、服务端真分页（延迟关联 Offset + Keyset 游标分页）、SQL 下推过滤/排序/聚合、
  白名单排序、确定性 Tie-breaker、慢查询日志、在线热备 backup()。
"""

from __future__ import annotations

import base64
from collections import OrderedDict
import contextlib
import copy
import functools
import hashlib
import json
import logging
import math
import queue
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from finreport_review import ReportReview, composition_rows, list_versions, restore_version

SCHEMA_PATH = Path(__file__).resolve().parent / "sql" / "finreport_schema.sql"
SCHEMA_VERSION = 5

# 分页与查询安全阈值（对齐《数据库开发标准》第五、九章）
DEFAULT_PAGE_SIZE = 30
MAX_PAGE_SIZE = 100
DEFAULT_SEARCH_LIMIT = 20
MAX_SEARCH_LIMIT = 50
MAX_COMPARE_IDS = 10
DEFAULT_POOL_SIZE = 16
_SQLITE_IN_CHUNK = 500
MAX_RETAINED_BATCHES = 100

SLOW_MS_POINT = 30.0
SLOW_MS_LIST = 150.0
SLOW_MS_AGG = 500.0

# 企业列表分页结果缓存条数上限（每条约几十 KB；改动数据时按版本号整体失效）。
PAGE_CACHE_MAX_ENTRIES = 48

logger = logging.getLogger("finreport.sql")

# 前端展示口径（严格对齐 doc/基础分析表20261201.xlsx 与 frontend/src/features/finreport/finreportModel.js）
BS_DISPLAY_SPEC: list[tuple[str, str]] = [
    ("总资产", "total_assets"),
    ("净资产", "net_assets"),
    ("资产负债率（%）", "debt_ratio"),
    ("流动资产合计", "current_assets_total"),
    ("货币资金", "cash"),
    ("交易性金融资产", "trading_financial_assets"),
    ("应收账款", "accounts_receivable"),
    ("预付账款", "prepayments"),
    ("其他应收款", "other_receivables"),
    ("存货", "inventory"),
    ("非流动资产合计", "noncurrent_assets_total"),
    ("长期股权投资", "long_term_equity_investment"),
    ("可供出售金融资产", "available_for_sale_financial_assets"),
    ("固定资产", "fixed_assets"),
    ("在建工程", "construction_in_progress"),
    ("无形资产", "intangible_assets"),
    ("流动负债合计", "current_liabilities_total"),
    ("短期借款", "short_term_borrowings"),
    ("应付账款", "accounts_payable"),
    ("预收账款", "advances_from_customers"),
    ("其他应付款", "other_payables"),
    ("非流动负债合计", "noncurrent_liabilities_total"),
    ("长期借款", "long_term_borrowings"),
    ("长期应付款", "long_term_payables"),
    ("实收资本", "paid_in_capital"),
    ("资本公积", "capital_reserve"),
    ("未分配利润", "retained_earnings"),
]

BS_ROWS = [label for label, _ in BS_DISPLAY_SPEC]

BS_ALL_COLS: tuple[str, ...] = (
    "total_assets",
    "net_assets",
    "debt_ratio",
    "current_assets_total",
    "cash",
    "trading_financial_assets",
    "accounts_receivable",
    "prepayments",
    "other_receivables",
    "inventory",
    "noncurrent_assets_total",
    "long_term_equity_investment",
    "available_for_sale_financial_assets",
    "fixed_assets",
    "construction_in_progress",
    "intangible_assets",
    "current_liabilities_total",
    "short_term_borrowings",
    "accounts_payable",
    "advances_from_customers",
    "other_payables",
    "noncurrent_liabilities_total",
    "long_term_borrowings",
    "long_term_payables",
    "paid_in_capital",
    "capital_reserve",
    "retained_earnings",
    "parent_equity",
    "current_portion_noncurrent_liab",
    "bonds_payable",
)

IS_DISPLAY_SPEC: list[tuple[str, int, str]] = [
    ("营业收入", 0, "revenue"),
    ("营业成本", 0, "cost_of_revenue"),
    ("毛利润", 0, "gross_profit"),
    ("税金及附加", 4, "taxes_and_surcharges"),
    ("期间费用", 0, "period_expenses"),
    ("销售费用", 4, "selling_expenses"),
    ("管理费用", 4, "admin_expenses"),
    ("研发费用", 4, "rd_expenses"),
    ("财务费用", 4, "finance_expenses"),
    ("其中：利息费用", 5, "interest_expense"),
    ("利息收入", 8, "interest_income"),
    ("核心经营利润", 0, "core_operating_profit"),
    ("非核心经营损益合计", 0, "noncore_operating_items"),
    ("其他收益", 8, "other_income"),
    ("投资收益", 8, "investment_income"),
    ("公允价值变动收益", 3, "fair_value_change_income"),
    ("信用减值损失", 3, "credit_impairment_loss"),
    ("资产减值损失", 3, "asset_impairment_loss"),
    ("资产处置收益", 3, "asset_disposal_income"),
    ("营业利润", 0, "operating_profit"),
    ("营业外收入", 7, "nonoperating_income"),
    ("营业外支出", 10, "nonoperating_expense"),
    ("利润总额", 0, "total_profit"),
    ("所得税费用", 7, "income_tax_expense"),
    ("净利润", 0, "net_profit"),
    ("归属于母公司股东的净利润", 6, "parent_net_profit"),
    ("少数股东损益", 4, "minority_profit"),
]

IS_ROWS = [[label, indent] for label, indent, _ in IS_DISPLAY_SPEC]
IS_ALL_COLS: tuple[str, ...] = tuple(col for _, _, col in IS_DISPLAY_SPEC)

CF_DISPLAY_SPEC: list[tuple[str, str]] = [
    ("经营活动现金净流量", "operating_net_cashflow"),
    ("销售商品、提供劳务收到的现金", "cash_from_sales"),
    ("收到的税费返还", "tax_refunds"),
    ("收到其他与经营活动有关的现金", "other_operating_cash_in"),
    ("经营活动现金流入小计", "operating_cash_in_total"),
    ("购买商品、接受劳务支付的现金", "cash_for_goods_services"),
    ("支付给职工以及为职工支付的现金", "cash_to_employees"),
    ("支付的各项税费", "cash_for_taxes"),
    ("支付其他与经营活动有关的现金", "other_operating_cash_out"),
    ("经营活动现金流出小计", "operating_cash_out_total"),
    ("投资活动产生的现金流量净额", "investing_net_cashflow"),
    ("收回投资收到的现金", "cash_recover_investments"),
    ("取得投资收益收到的现金", "cash_investment_returns"),
    ("处置固定资产、无形资产和其他长期资产收回的现金净额", "cash_dispose_long_assets"),
    ("处置子公司及其他营业单位收到的现金净额", "cash_dispose_subsidiaries"),
    ("收到其他与投资活动有关的现金", "other_investing_cash_in"),
    ("投资活动现金流入小计", "investing_cash_in_total"),
    ("购建固定资产、无形资产和其他长期资产支付的现金", "cash_construct_long_assets"),
    ("投资支付的现金", "cash_investments_paid"),
    ("取得子公司及其他营业单位支付的现金净额", "cash_acquire_subsidiaries"),
    ("支付其他与投资活动有关的现金", "other_investing_cash_out"),
    ("投资活动现金流出小计", "investing_cash_out_total"),
    ("筹资活动产生的现金流量净额", "financing_net_cashflow"),
    ("吸收投资收到的现金", "cash_investments_received"),
    ("其中：子公司吸收少数股东投资收到的现金", "cash_minority_investments"),
    ("取得借款收到的现金", "cash_borrowings_received"),
    ("收到其他与筹资活动有关的现金", "other_financing_cash_in"),
    ("筹资活动现金流入小计", "financing_cash_in_total"),
    ("偿还债务支付的现金", "cash_debt_repaid"),
    ("分配股利、利润或偿付利息支付的现金", "cash_dividends_interest"),
    ("其中：子公司支付给少数股东的股利、利润", "cash_minority_dividends"),
    ("支付其他与筹资活动有关的现金", "other_financing_cash_out"),
    ("筹资活动现金流出小计", "financing_cash_out_total"),
]

CF_ROWS = [label for label, _ in CF_DISPLAY_SPEC]
CF_ALL_COLS: tuple[str, ...] = tuple(col for _, col in CF_DISPLAY_SPEC) + (
    "depreciation",
    "amortization",
)

KPI_TABLE_COLS: tuple[str, ...] = (
    "company_id",
    "period_code",
    "fiscal_year",
    "period_type",
    "revenue",
    "cost_of_revenue",
    "gross_profit",
    "net_profit",
    "parent_net_profit",
    "core_operating_profit",
    "total_assets",
    "net_assets",
    "avg_net_assets",
    "total_liabilities",
    "ocf",
    "net_margin",
    "gross_margin",
    "debt_ratio",
    "roe_total",
    "roe_valid",
    "roe_parent",
    "rd_rate",
    "asset_turnover",
    "cash_coverage",
)

# 动态排序白名单（严禁拼接用户输入进 ORDER BY）
# key -> (SQL 排序列表达式, 排序方向)
SORT_WHITELIST: dict[str, tuple[str, str]] = {
    "rev25_desc": ("k25.revenue", "DESC"),
    "rev25_asc": ("k25.revenue", "ASC"),
    "np25_desc": ("k25.net_profit", "DESC"),
    "np25_asc": ("k25.net_profit", "ASC"),
    "nm25_desc": ("k25.net_margin", "DESC"),
    "gm25_desc": ("k25.gross_margin", "DESC"),
    "ta25_desc": ("k25.total_assets", "DESC"),
    "roe25_desc": ("k25.roe_total", "DESC"),
    "ocf25_desc": ("k25.ocf", "DESC"),
}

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

PLANNED_CHAINS = ["低空经济产业链", "生物医药产业链", "人形机器人产业链", "商业航天产业链"]

CHAIN_ALIASES = {
    "ic": "ic",
    "integrated-circuit": "ic",
    "integratedcircuit": "ic",
    "集成电路": "ic",
    "集成电路产业链": "ic",
    "storage": "storage",
    "es": "storage",
    "power": "storage",
    "储能": "storage",
    "储能产业": "storage",
    "储能产业链": "storage",
    "电力装备含储能": "storage",
    "compute": "compute",
    "ai": "compute",
    "算力": "compute",
    "算力产业": "compute",
    "算力产业链": "compute",
}

DEFAULT_BS_NOTE = "金额单位为亿元。变动列统一显示为 %，金额按差额÷上期绝对值计算，资产负债率取本期比率减上期比率。"
DEFAULT_IS_NOTE = "金额单位为亿元。变动幅度＝差额÷上期绝对值。"
DEFAULT_CF_NOTE = "金额单位为亿元。变动幅度＝差额÷上期绝对值。"
DEFAULT_REV_NOTE = "变动列统一显示为 %，收入、成本及毛利按差额÷上期绝对值计算，占比和毛利率取本期比率减上期比率。"
DEFAULT_PA_NOTE = (
    "变动列统一显示为 %。百分比指标取本期比率减上期比率，倍数及周转次数按差额÷上期绝对值计算。"
    "比率差显示 2.00pp 表示上升 2 个百分点。"
)

RECONCILIATION_RULES: dict[str, tuple[str, str]] = {
    "bs_assets_sum": ("bs", "流动资产合计+非流动资产合计=总资产"),
    "bs_liab_sum": ("bs", "流动负债合计+非流动负债合计=总资产-净资产"),
    "is_noncore_match": (
        "is",
        "非核心经营损益合计=营业利润-核心经营利润；非核心经营损益合计=其他收益+投资收益+公允价值变动收益+信用减值损失+资产减值损失+资产处置收益",
    ),
    "is_total_profit": ("is", "利润总额=营业利润+营业外收入-营业外支出"),
    "is_rev_sum": ("is_vs_rev", "营业收入=主营业务收入表中的各项分类收入的合计数"),
    "is_cost_sum": ("is_vs_rev", "营业成本=主营业务收入表中的各项分类成本的合计数"),
    "is_gp_sum": ("is_vs_rev", "毛利润=主营业务收入表中的各项分类毛利润的合计数"),
    "cf_operating_net": ("cf", "经营活动现金净流量=经营活动现金流入小计-经营活动现金流出小计"),
    "cf_investing_net": ("cf", "投资活动现金净流量=投资活动现金流入小计-投资活动现金流出小计"),
    "cf_financing_net": ("cf", "筹资活动现金净流量=筹资活动现金流入小计-筹资活动现金流出小计"),
    "rev_line_gp": ("rev", "各项产品线分类各自的毛利=营业收入-营业成本"),
    "rev_line_gm": ("rev", "各项产品线分类各自的毛利率=毛利/营业收入"),
    "rev_gp_share_sum": ("rev", "各项产品线分类各自的毛利贡献占比合计=100%"),
}

CHECK_STATUS_WHITELIST = {"pass", "precision_match", "diff", "insufficient"}
SCOPE_WHITELIST = {"consolidated", "parent"}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def cover_sort_key(item: tuple[Any, int, str]) -> tuple[int, float, int]:
    """复刻 SQL 的 `ORDER BY (revenue IS NULL) ASC, revenue DESC, company_id ASC`。

    SQLite 3.24 没有窗口函数（ROW_NUMBER/OVER 需 3.25+），环节覆盖度排名改在
    Python 侧完成，这里保持与原 ORDER BY 完全一致的排序语义：
    有营收的排前面 → 营收高的在前 → 并列按 company_id 升序。
    """
    revenue, company_id, _name = item
    if revenue is None:
        return (1, 0.0, company_id)
    try:
        return (0, -float(revenue), company_id)
    except (TypeError, ValueError):
        return (0, 0.0, company_id)


def _iter_chunks(items: list[Any], size: int = _SQLITE_IN_CHUNK) -> Iterator[list[Any]]:
    """按 SQLite 绑定变量安全上限切分 IN (...) 列表，兼容旧版 SQLite（上限 999）。"""
    for idx in range(0, len(items), size):
        yield items[idx : idx + size]


def _pooled_read(fn: Any) -> Any:
    """将读方法包裹在有界连接池借出/归还生命周期内，支持嵌套复用同一连接，杜绝线程连接泄漏。"""

    @functools.wraps(fn)
    def wrapper(self: Any, *args: Any, **kwargs: Any) -> Any:
        with self._read_conn():
            return fn(self, *args, **kwargs)

    return wrapper


def normalize_chain_code(value: str) -> str:
    text = str(value or "").strip().lower()
    if text in CHAIN_ALIASES:
        return CHAIN_ALIASES[text]
    cleaned = text
    for ch in ("（", "）", "(", ")", " ", "·", "_", "—", "-"):
        cleaned = cleaned.replace(ch, "")
    return CHAIN_ALIASES.get(cleaned, CHAIN_ALIASES.get(text, text))


def security_code(raw: str) -> str:
    """证券代码是文本。仅显式 .HK 可恢复省略的前导零，裸数字不补位。"""
    value = str(raw or "").strip().upper()
    code, _, market = value.partition(".")
    if not re.fullmatch(r"[0-9]{1,6}", code) or value.endswith("."):
        return ""
    if market == "HK" and len(code) <= 5:
        return code.zfill(5)
    if not market and len(code) in (5, 6):
        return code
    if len(code) == 6 and market in ("SH", "SZ", "BJ"):
        expected = {"SH": ("60", "68"), "SZ": ("00", "30"), "BJ": ("4", "8", "9")}
        if code.startswith(expected[market]):
            return code
    return ""


def _report_id(row: sqlite3.Row) -> str:
    return row["stock_code"] or f"id:{row['company_id']}"


def _report_board(row: sqlite3.Row) -> str:
    code = row["stock_code"] or ""
    if len(code) == 5:
        return "港股"
    return row["board"] or ("A股" if len(code) == 6 else "")


def _internal_id(raw: str) -> int | None:
    if re.fullmatch(r"id:[1-9][0-9]{0,18}", raw):
        number = int(raw[3:])
        if number <= 2**63 - 1:
            return number
    return None


def parse_period_code(raw: str) -> tuple[str, int, str]:
    text = str(raw or "").strip()
    m = re.search(r"(20\d{2})", text)
    if not m:
        raise ValueError(f"无法解析报告期：{raw!r}")
    year = int(m.group(1))
    upper = text.upper()
    if "半年" in text or "中报" in text or "H1" in upper or "1-6" in text:
        return f"{year}H1", year, "H1"
    if "一季" in text or "Q1" in upper:
        return f"{year}Q1", year, "Q1"
    if "三季" in text or "Q3" in upper:
        return f"{year}Q3", year, "Q3"
    return str(year), year, "FY"


def to_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if math.isnan(value) or math.isinf(value):
            return None
        return float(value)
    text = str(value).strip().replace(",", "")
    if not text or text in {"—", "-", "--", "N/A", "nan", "None"}:
        return None
    try:
        num = float(text)
        return None if (math.isnan(num) or math.isinf(num)) else num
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


def make_five_tuple(
    v_y1: float | None,
    v_y2: float | None,
    v_y3: float | None,
    *,
    is_pct_diff: bool = False,
    digits: int = 4,
) -> list[float | None]:
    c2 = diff_chg(v_y2, v_y1) if is_pct_diff else rel_chg(v_y2, v_y1)
    c3 = diff_chg(v_y3, v_y2) if is_pct_diff else rel_chg(v_y3, v_y2)
    return [
        rnd(v_y1, digits),
        rnd(v_y2, digits),
        rnd(c2, digits),
        rnd(v_y3, digits),
        rnd(c3, digits),
    ]


def tokenize_for_fts(text: str) -> str:
    """将中文按单字拆词、英文/数字保留词元，支持 FTS5 单字/多字中文子串与代码前缀匹配。"""
    parts = re.findall(r"[\u4e00-\u9fff]|[a-z0-9]+", str(text or "").lower())
    return " ".join(parts)


def build_fts_query(raw: str) -> str:
    """将用户输入安全转为 FTS5 MATCH 表达式（完全剥离特殊操作符，杜绝语法注入）。"""
    tokens: list[str] = []
    for chunk in str(raw or "").strip().lower().split():
        for run in re.findall(r"[\u4e00-\u9fff]+|[a-z0-9]+", chunk):
            if "\u4e00" <= run[0] <= "\u9fff":
                if len(run) == 1:
                    tokens.append(f'"{run}"')
                else:
                    tokens.append('"' + " ".join(list(run)) + '"')
            else:
                tokens.append(f'"{run}"*')
    return " ".join(tokens)


def encode_cursor(sort: str, sort_val: float | None, company_id: int) -> str:
    payload = json.dumps({"s": sort, "v": sort_val, "id": int(company_id)}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def decode_cursor(token: str, expected_sort: str) -> tuple[float | None, int]:
    try:
        raw = base64.urlsafe_b64decode(token.encode("ascii"))
        obj = json.loads(raw.decode("utf-8"))
        if obj.get("s") != expected_sort:
            raise ValueError("游标排序字段不匹配")
        cid = int(obj["id"])
        val = obj.get("v")
        return (float(val) if val is not None else None), cid
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"非法分页游标：{exc}") from exc


def _classify_diff(diff: float, *, pass_tol: float = 1e-4, precision_tol: float = 1e-2) -> str:
    ad = abs(diff)
    if ad <= pass_tol:
        return "pass"
    if ad <= precision_tol:
        return "precision_match"
    return "diff"


def _schema_dict() -> dict[str, Any]:
    return {
        "bs_rows": BS_ROWS,
        "is_rows": IS_ROWS,
        "cf_rows": CF_ROWS,
        "dp_rows": DP_ROWS,
        "pa_secs": PA_SECS,
    }


# 三条链报表中已核对的北交所换码，来源 https://www.bse.cn/service/code_mapping.html 。
# 只认明确的对应关系，部分新代码连末三位也有变化，不能按号段推算。
_ZIP_BSE_CODES = {
    "430139": "920139", "873693": "920693", "835179": "920179", "831526": "920526",
    "835368": "920368", "835438": "920438", "838971": "920971", "838402": "920402",
}
_BSE_ALIASES = {**_ZIP_BSE_CODES, **{new: old for old, new in _ZIP_BSE_CODES.items()}}


def zip_stock_code(code: str | None) -> str:
    """仅用于工作簿比较和建档，不改变已有企业的主代码。"""
    return _ZIP_BSE_CODES.get(code, code) if code else ""


def zip_company_name(name: str) -> str:
    return re.sub(r"\s+", "", name).replace("(", "（").replace(")", "）")


class _WorkbookCompanies:
    """在当前写事务内核对单户或整包。任一标识指向其他企业，都不能用另一标识覆盖。"""

    def __init__(self, conn):
        self.by_key = {}
        self.seen = set()
        rows = conn.execute(
            "SELECT company_id,full_name,short_name,stock_code,stock_symbol,credit_code,exchange,is_listed,board,region "
            "FROM fr_company"
        )
        for row in rows:
            for key in self._keys(row):
                self.by_key.setdefault(key, []).append(row)

    @staticmethod
    def _keys(meta):
        values = {
            "名称": zip_company_name(meta["full_name"]),
            "证券代码": zip_stock_code(meta["stock_code"]),
            "信用代码": meta["credit_code"],
        }
        return {(kind, value) for kind, value in values.items() if value}

    def resolve(self, item):
        meta = dict(item["company_meta"])
        for field in ("full_name", "stock_code", "credit_code"):
            meta[field] = str(meta.get(field) or "").strip()
        meta["full_name"] = meta["full_name"] or str(meta.get("short_name") or "").strip()
        label = item.get("fileName") or meta["full_name"]
        if meta["stock_code"]:
            meta["stock_code"] = security_code(meta["stock_code"])
            if not meta["stock_code"]:
                raise ValueError(f"{label}：证券代码格式错误，请保留前导零并核对市场。")
        keys = self._keys(meta)
        if self.seen & keys:
            raise ValueError(f"{label}：同一企业在导入包中对应多份财报，请先核实。")
        self.seen.update(keys)
        matches = {row["company_id"]: row for key in keys for row in self.by_key.get(key, ())}
        if len(matches) > 1:
            raise ValueError(f"{label}：企业名称、证券代码或信用代码指向多家企业，标识冲突。")

        old = next(iter(matches.values()), None)
        code = zip_stock_code(meta["stock_code"])
        if old:
            existing = dict(self._keys(old))
            for kind, value in keys:
                if kind in existing and existing[kind] != value:
                    raise ValueError(f"{label}：与库内企业「{old['full_name']}」的{kind}冲突，请核对报表。")
            # 财报上传只补空缺。已有代码的企业保留原上市状态（含退市企业）。
            for field in ("full_name", "short_name", "credit_code", "board", "region"):
                if old[field]:
                    meta[field] = old[field]
            meta["is_listed"] = bool(old["is_listed"] or (not old["stock_code"] and code))
            code = old["stock_code"] or code
            if old["stock_code"]:
                meta["exchange"] = old["exchange"] or meta.get("exchange", "")
                meta["stock_symbol"] = old["stock_symbol"] or meta.get("stock_symbol")
        meta["stock_code"] = code or None
        symbol = meta.get("stock_symbol")
        if symbol and code:
            _, sep, market = symbol.partition(".")
            if zip_stock_code(security_code(symbol)) != zip_stock_code(code):
                raise ValueError(f"{label}：证券代码与交易所代码冲突，请核对报表。")
            meta["stock_symbol"] = code + sep + market
        if len(code) == 5:
            meta.update(exchange="港交所", board="港股", stock_symbol=code + ".HK")
        return meta


class FinReportStore:
    """产业链财报 SQLite 持久层（有界连接池 + WAL 并发读 + BEGIN IMMEDIATE 写事务）。"""

    def __init__(self, db_path: str | Path, *, pool_size: int = DEFAULT_POOL_SIZE):
        self._path = Path(db_path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._pool_size = max(2, int(pool_size or DEFAULT_POOL_SIZE))
        self._pool: queue.LifoQueue[sqlite3.Connection] = queue.LifoQueue(maxsize=self._pool_size)
        self._closed = False
        self._close_lock = threading.Lock()
        self._tx_local = threading.local()
        self._compat_conn: sqlite3.Connection | None = None
        self._write_lock = threading.RLock()
        self._cache_lock = threading.Lock()
        self._meta_cache: dict[int, tuple[int, dict[str, Any]]] = {}
        self._catalog_cache: dict[tuple[int, str], tuple[int, dict[str, Any]]] = {}
        self._stats_cache: tuple[int, dict[str, Any]] | None = None
        # 企业列表分页结果缓存：多人同时看同一链首页/翻同一页时直接命中，
        # 避免每次请求都跑 SQL + 回表组装（并发下 SQLite 读开销会被放大）。
        self._page_cache: OrderedDict[tuple, tuple[int, dict[str, Any]]] = OrderedDict()
        # 目录单飞锁：冷缓存时多个并发请求只让一个线程重算，其余等结果。
        self._meta_build_lock = threading.Lock()
        self._catalog_build_lock = threading.Lock()
        self._version = 0
        self._init_and_migrate()

    @property
    def version(self) -> int:
        """数据版本号：任何写入提交后递增，供外部做响应字节缓存失效判断。"""
        return self._version

    @property
    def db_path(self) -> Path:
        return self._path

    def _open_conn(self) -> sqlite3.Connection:
        # 连接池按「单次借出独占」调度，同一时刻最多仅一个线程使用同一连接，安全复用且杜绝短命线程句柄泄漏
        conn = sqlite3.connect(str(self._path), isolation_level=None, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.execute("PRAGMA synchronous = NORMAL")
        return conn

    def _checkout_conn(self) -> sqlite3.Connection:
        if self._closed:
            raise sqlite3.ProgrammingError("FinReportStore 已关闭")
        try:
            return self._pool.get_nowait()
        except queue.Empty:
            return self._open_conn()

    def _checkin_conn(self, conn: sqlite3.Connection) -> None:
        try:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
        except Exception:
            try:
                conn.close()
            except Exception:
                pass
            return
        if self._closed:
            try:
                conn.close()
            except Exception:
                pass
            return
        try:
            self._pool.put_nowait(conn)
        except queue.Full:
            try:
                conn.close()
            except Exception:
                pass

    @contextlib.contextmanager
    def _read_conn(self) -> Iterator[sqlite3.Connection]:
        """从有界连接池借出只读连接，离开上下文立即归还（超出池上限即刻关闭），嵌套调用自动复用。"""
        tx_conn = getattr(self._tx_local, "tx_conn", None)
        if tx_conn is not None:
            yield tx_conn
            return
        read_conn = getattr(self._tx_local, "read_conn", None)
        if read_conn is not None:
            yield read_conn
            return
        conn = self._checkout_conn()
        self._tx_local.read_conn = conn
        try:
            yield conn
        finally:
            self._tx_local.read_conn = None
            self._checkin_conn(conn)

    def _conn(self) -> sqlite3.Connection:
        """获取当前上下文绑定的连接（优先写事务连接，其次读作用域连接，最后单实例兼容连接）。"""
        tx_conn = getattr(self._tx_local, "tx_conn", None)
        if tx_conn is not None:
            return tx_conn
        read_conn = getattr(self._tx_local, "read_conn", None)
        if read_conn is not None:
            return read_conn
        with self._close_lock:
            if self._closed:
                raise sqlite3.ProgrammingError("FinReportStore 已关闭")
            if self._compat_conn is None:
                self._compat_conn = self._open_conn()
            return self._compat_conn

    @contextlib.contextmanager
    def _write_tx(self) -> Iterator[sqlite3.Connection]:
        """显式 BEGIN IMMEDIATE 写事务（配合写锁串行化写入，提交后在锁内同步失效缓存）。"""
        with self._write_lock:
            existing = getattr(self._tx_local, "tx_conn", None)
            if existing is not None:
                # 嵌套事务复用外层事务
                yield existing
                return
            conn = self._checkout_conn()
            self._tx_local.tx_conn = conn
            try:
                conn.execute("BEGIN IMMEDIATE")
                yield conn
                conn.execute("COMMIT")
                self._invalidate()
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
            finally:
                self._tx_local.tx_conn = None
                self._checkin_conn(conn)

    def _invalidate(self) -> None:
        with self._cache_lock:
            self._version += 1
            self._meta_cache.clear()
            self._catalog_cache.clear()
            self._stats_cache = None
            self._page_cache.clear()

    def _log_slow(self, label: str, elapsed_ms: float, threshold_ms: float, row_count: int) -> None:
        if elapsed_ms > threshold_ms:
            logger.warning(
                "slow_query label=%s elapsed_ms=%.2f threshold_ms=%.0f rows=%d",
                label,
                elapsed_ms,
                threshold_ms,
                row_count,
            )

    @staticmethod
    def _migrate_revenue_rows(conn: sqlite3.Connection, ddl: str) -> None:
        """SQLite 的表级 UNIQUE 需要重建表。沿用建库定义，在同一事务内保留旧行及主键。"""
        table = "fr_revenue_composition"
        if any(r[1] == "product_seq" for r in conn.execute(f"PRAGMA table_info({table})")):
            return

        def create(statement: str) -> None:
            # executescript 会提前提交当前事务，这里只执行指定的单条 DDL。
            start = ddl.index(statement)
            conn.execute(ddl[start:ddl.index(";", start) + 1])

        conn.execute(f"ALTER TABLE {table} RENAME TO fr_rev_before_v5")
        create(f"CREATE TABLE IF NOT EXISTS {table} (")
        cols = ",".join(r[1] for r in conn.execute(f"PRAGMA table_info({table})") if r[1] != "product_seq")
        conn.execute(f"INSERT INTO {table} ({cols},product_seq) SELECT {cols},0 FROM fr_rev_before_v5")
        conn.execute("DROP TABLE fr_rev_before_v5")
        create("CREATE INDEX IF NOT EXISTS ix_fr_revcomp_company")

    def _init_and_migrate(self) -> None:
        ddl = SCHEMA_PATH.read_text(encoding="utf-8")
        with self._write_lock:
            with self._read_conn() as conn:
                conn.executescript(ddl)
                # executescript 后重新确认核心 PRAGMA
                conn.execute("PRAGMA foreign_keys = ON")
                conn.execute("PRAGMA busy_timeout = 5000")
                conn.execute("PRAGMA synchronous = NORMAL")
                cur_ver = int(conn.execute("PRAGMA user_version").fetchone()[0])
                if cur_ver < SCHEMA_VERSION:
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        if cur_ver < 1:
                            conn.execute(
                                "INSERT OR IGNORE INTO fr_schema_migrations(version, description, applied_at) VALUES(?,?,?)",
                                (1, "v2.0 五页基础分析表宽表初始结构", utc_now()),
                            )
                        if cur_ver < 2:
                            conn.execute("DROP INDEX IF EXISTS ix_fr_recon_company_status")
                            self._refresh_kpi_rows(conn, company_id=None)
                            self._refresh_fts_rows(conn, company_id=None)
                            conn.execute(
                                "INSERT OR IGNORE INTO fr_schema_migrations(version, description, applied_at) VALUES(?,?,?)",
                                (2, "新增 fr_company_period_kpi 物化表、fr_company_fts 全文索引及覆盖索引", utc_now()),
                            )
                        if cur_ver < 3:
                            existing_cols = {
                                r[1] for r in conn.execute("PRAGMA table_info(fr_chain_segment)").fetchall()
                            }
                            for col_name, col_def in (
                                ("segment_code", "TEXT NOT NULL DEFAULT ''"),
                                ("position", "TEXT NOT NULL DEFAULT ''"),
                                ("note", "TEXT NOT NULL DEFAULT ''"),
                                ("listed_count", "INTEGER NOT NULL DEFAULT 0"),
                            ):
                                if col_name not in existing_cols:
                                    conn.execute(f"ALTER TABLE fr_chain_segment ADD COLUMN {col_name} {col_def}")
                            conn.execute(
                                """
                                CREATE TABLE IF NOT EXISTS fr_chain_subsegment (
                                  subsegment_id   INTEGER PRIMARY KEY AUTOINCREMENT,
                                  chain_code      TEXT NOT NULL REFERENCES fr_chain(chain_code) ON DELETE CASCADE,
                                  level1_name     TEXT NOT NULL,
                                  subsegment_name TEXT NOT NULL,
                                  node_key        TEXT NOT NULL DEFAULT '',
                                  code2           TEXT NOT NULL DEFAULT '',
                                  note            TEXT NOT NULL DEFAULT '',
                                  pool_count      INTEGER NOT NULL DEFAULT 0,
                                  listed_count    INTEGER NOT NULL DEFAULT 0,
                                  sort_order      INTEGER NOT NULL DEFAULT 100,
                                  UNIQUE (chain_code, level1_name, subsegment_name)
                                )
                                """
                            )
                            conn.execute(
                                "CREATE INDEX IF NOT EXISTS ix_fr_subseg_chain_l1 "
                                "ON fr_chain_subsegment(chain_code, level1_name, sort_order)"
                            )
                            conn.execute(
                                "CREATE INDEX IF NOT EXISTS ix_fr_cc_chain_l1_l2 "
                                "ON fr_company_chain(chain_code, is_primary, level1_segment, level2_segment)"
                            )
                            conn.execute(
                                "INSERT OR IGNORE INTO fr_schema_migrations(version, description, applied_at) VALUES(?,?,?)",
                                (3, "对齐产业链主页一二级环节骨架（fr_chain_segment 扩展 + fr_chain_subsegment）", utc_now()),
                            )
                        if cur_ver < 4:
                            conn.execute(
                                "INSERT OR IGNORE INTO fr_schema_migrations(version, description, applied_at) VALUES(?,?,?)",
                                (4, "企业共享财报变更前版本及有条件回退", utc_now()),
                            )
                        if cur_ver < 5:
                            self._migrate_revenue_rows(conn, ddl)
                            conn.execute(
                                "INSERT OR IGNORE INTO fr_schema_migrations(version, description, applied_at) VALUES(?,?,?)",
                                (5, "营业收入构成保留同名明细序号", utc_now()),
                            )
                        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                        conn.execute("COMMIT")
                    except Exception:
                        if conn.in_transaction:
                            conn.execute("ROLLBACK")
                        raise
                    conn.execute("ANALYZE")

    def close(self) -> None:
        with self._close_lock:
            self._closed = True
            compat = self._compat_conn
            self._compat_conn = None
        if compat is not None:
            try:
                compat.close()
            except Exception:
                pass
        while True:
            try:
                conn = self._pool.get_nowait()
            except queue.Empty:
                break
            try:
                conn.close()
            except Exception:
                pass

    def pool_size(self) -> int:
        """当前池中闲置连接数（用于单测验证连接池有界不泄漏）。"""
        return self._pool.qsize()

    def schema_version(self) -> int:
        with self._read_conn() as conn:
            return int(conn.execute("PRAGMA user_version").fetchone()[0])

    def analyze(self) -> None:
        with self._write_lock:
            with self._read_conn() as conn:
                conn.execute("ANALYZE")

    def vacuum(self) -> None:
        """执行 VACUUM 压缩空洞页面并截断 WAL 文件。"""
        with self._write_lock:
            with self._read_conn() as conn:
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                conn.execute("VACUUM")
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")

    def backup_to(self, dest_path: str | Path) -> Path:
        """WAL 模式安全在线热备（使用 SQLite 原生 backup API，严禁直接 cp 文件）。"""
        dest = Path(dest_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with self._read_conn() as src:
            dst_conn = sqlite3.connect(str(dest))
            try:
                src.backup(dst_conn)
            finally:
                dst_conn.close()
        return dest

    # ========================================================================
    # 受控物化表与 FTS5 索引刷新（源表为唯一真相，由写路径自动维护）
    # ========================================================================

    def _refresh_kpi_rows(self, conn: sqlite3.Connection, company_id: int | None = None) -> None:
        now = utc_now()
        cols_sql = ", ".join(KPI_TABLE_COLS)
        if company_id is not None:
            conn.execute("DELETE FROM fr_company_period_kpi WHERE company_id = ?", (int(company_id),))
            conn.execute(
                f"""
                INSERT INTO fr_company_period_kpi({cols_sql}, recomputed_at)
                SELECT {cols_sql}, ?
                FROM v_company_period_kpi
                WHERE company_id = ?
                """,
                (now, int(company_id)),
            )
        else:
            conn.execute("DELETE FROM fr_company_period_kpi")
            conn.execute(
                f"""
                INSERT INTO fr_company_period_kpi({cols_sql}, recomputed_at)
                SELECT {cols_sql}, ?
                FROM v_company_period_kpi
                """,
                (now,),
            )

    @staticmethod
    def _refresh_fts_rows(conn: sqlite3.Connection, company_id: int | None = None) -> None:
        if company_id is not None:
            cid = int(company_id)
            conn.execute("DELETE FROM fr_company_fts WHERE company_id = ?", (cid,))
            comp_rows = conn.execute(
                """
                SELECT company_id, stock_code, short_name, full_name, aliases_json, region
                FROM fr_company
                WHERE company_id = ?
                """,
                (cid,),
            ).fetchall()
            cc_rows = conn.execute(
                """
                SELECT cc.company_id, c.short_name AS chain_short, cc.level1_segment,
                       cc.level2_segment, cc.level3_segment, cc.cross_label
                FROM fr_company_chain cc
                JOIN fr_chain c ON c.chain_code = cc.chain_code
                WHERE cc.company_id = ?
                """,
                (cid,),
            ).fetchall()
        else:
            conn.execute("DELETE FROM fr_company_fts")
            comp_rows = conn.execute(
                """
                SELECT company_id, stock_code, short_name, full_name, aliases_json, region
                FROM fr_company
                """
            ).fetchall()
            cc_rows = conn.execute(
                """
                SELECT cc.company_id, c.short_name AS chain_short, cc.level1_segment,
                       cc.level2_segment, cc.level3_segment, cc.cross_label
                FROM fr_company_chain cc
                JOIN fr_chain c ON c.chain_code = cc.chain_code
                """
            ).fetchall()

        cc_by_cid: dict[int, list[sqlite3.Row]] = {}
        for r in cc_rows:
            cc_by_cid.setdefault(r["company_id"], []).append(r)

        batch_rows: list[tuple[int, str]] = []
        for comp in comp_rows:
            cid = comp["company_id"]
            try:
                aliases = json.loads(comp["aliases_json"] or "[]")
            except json.JSONDecodeError:
                aliases = []
            parts = [
                comp["stock_code"] or "",
                comp["short_name"] or "",
                comp["full_name"] or "",
                " ".join(str(a) for a in aliases if a),
                comp["region"] or "",
            ]
            for cc in cc_by_cid.get(cid, []):
                parts.extend(
                    [
                        cc["chain_short"] or "",
                        cc["level1_segment"] or "",
                        cc["level2_segment"] or "",
                        cc["level3_segment"] or "",
                        cc["cross_label"] or "",
                    ]
                )
            batch_rows.append((cid, tokenize_for_fts(" ".join(parts))))

        if batch_rows:
            conn.executemany(
                "INSERT INTO fr_company_fts(company_id, search_text) VALUES(?, ?)",
                batch_rows,
            )

    def refresh_derived_tables(self, company_id: int | None = None) -> None:
        with self._write_tx() as conn:
            self._refresh_kpi_rows(conn, company_id=company_id)
            self._refresh_fts_rows(conn, company_id=company_id)
        self._invalidate()

    # ========================================================================
    # 写入接口（主数据、批次、五页基础表、勾稽校验）
    # ========================================================================

    def upsert_chain(
        self,
        chain_code: str,
        *,
        name: str,
        short_name: str,
        atlas_group_id: str | None = None,
        en_label: str = "",
        tagline: str = "",
        color_token: str = "--chart-1",
        status: str = "active",
        pool_total: int = 0,
        listed_target: int = 0,
        sort_order: int = 100,
    ) -> None:
        code = normalize_chain_code(chain_code)
        now = utc_now()
        with self._write_tx() as conn:
            conn.execute(
                """
                INSERT INTO fr_chain(
                  chain_code, atlas_group_id, name, short_name, en_label, tagline,
                  color_token, status, pool_total, listed_target, sort_order, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(chain_code) DO UPDATE SET
                  atlas_group_id = excluded.atlas_group_id,
                  name           = excluded.name,
                  short_name     = excluded.short_name,
                  en_label       = excluded.en_label,
                  tagline        = excluded.tagline,
                  color_token    = excluded.color_token,
                  status         = excluded.status,
                  pool_total     = excluded.pool_total,
                  listed_target  = excluded.listed_target,
                  sort_order     = excluded.sort_order,
                  updated_at     = excluded.updated_at
                """,
                (
                    code,
                    atlas_group_id,
                    name,
                    short_name,
                    en_label,
                    tagline,
                    color_token,
                    status,
                    int(pool_total),
                    int(listed_target),
                    int(sort_order),
                    now,
                ),
            )
        self._invalidate()

    def replace_chain_segments(self, chain_code: str, segments: list[tuple[str, int]]) -> None:
        code = normalize_chain_code(chain_code)
        with self._write_tx() as conn:
            conn.execute("DELETE FROM fr_chain_subsegment WHERE chain_code = ?", (code,))
            conn.execute("DELETE FROM fr_chain_segment WHERE chain_code = ?", (code,))
            conn.executemany(
                "INSERT INTO fr_chain_segment(chain_code, segment_name, pool_count, sort_order) VALUES(?,?,?,?)",
                [(code, str(seg_name).strip(), int(pool_count), idx + 1) for idx, (seg_name, pool_count) in enumerate(segments)],
            )
        self._invalidate()

    def replace_chain_skeleton(self, chain_code: str, levels: list[dict[str, Any]]) -> None:
        """以产业链主页 *-chain.json 为准，原子写入该链全部一级/二级环节骨架。"""
        code = normalize_chain_code(chain_code)
        l1_rows: list[tuple[Any, ...]] = []
        l2_rows: list[tuple[Any, ...]] = []
        seen_l1: set[str] = set()
        for idx, lv in enumerate(levels, start=1):
            l1_name = str(lv.get("name") or lv.get("label") or "").strip()
            if not l1_name or l1_name in seen_l1:
                continue
            seen_l1.add(l1_name)
            l1_code = str(lv.get("code") or lv.get("segment_code") or "").strip()
            pos = str(lv.get("position") or "").strip()
            note = str(lv.get("note") or "").strip()
            pool_cnt = int(lv.get("pool_count") if lv.get("pool_count") is not None else (lv.get("companyCount") or 0))
            listed_cnt = int(
                lv.get("listed_count") if lv.get("listed_count") is not None else (lv.get("listedCount") or 0)
            )
            order = int(lv.get("sort_order") or lv.get("order") or idx)
            l1_rows.append((code, l1_name, l1_code, pos, note, pool_cnt, listed_cnt, order))

            seen_l2: set[str] = set()
            for sub_idx, child in enumerate(lv.get("children") or [], start=1):
                l2_name = str(child.get("name") or child.get("label") or "").strip()
                if not l2_name or l2_name in seen_l2:
                    continue
                seen_l2.add(l2_name)
                node_key = str(child.get("node_key") or child.get("nodeKey") or "").strip()
                code2 = str(child.get("code2") or child.get("code") or "").strip()
                sub_note = str(child.get("note") or "").strip()
                sub_pool = int(
                    child.get("pool_count")
                    if child.get("pool_count") is not None
                    else (child.get("companyCount") or 0)
                )
                sub_listed = int(
                    child.get("listed_count")
                    if child.get("listed_count") is not None
                    else (child.get("listedCount") or 0)
                )
                sub_order = int(child.get("sort_order") or child.get("order") or sub_idx)
                l2_rows.append((code, l1_name, l2_name, node_key, code2, sub_note, sub_pool, sub_listed, sub_order))

        with self._write_tx() as conn:
            conn.execute("DELETE FROM fr_chain_subsegment WHERE chain_code = ?", (code,))
            conn.execute("DELETE FROM fr_chain_segment WHERE chain_code = ?", (code,))
            conn.executemany(
                """
                INSERT INTO fr_chain_segment(
                  chain_code, segment_name, segment_code, position, note, pool_count, listed_count, sort_order
                ) VALUES(?,?,?,?,?,?,?,?)
                """,
                l1_rows,
            )
            if l2_rows:
                conn.executemany(
                    """
                    INSERT INTO fr_chain_subsegment(
                      chain_code, level1_name, subsegment_name, node_key, code2, note,
                      pool_count, listed_count, sort_order
                    ) VALUES(?,?,?,?,?,?,?,?,?)
                    """,
                    l2_rows,
                )
        self._invalidate()

    def _upsert_company_in_conn(
        self,
        conn: sqlite3.Connection,
        *,
        short_name: str,
        full_name: str,
        credit_code: str | None = None,
        stock_code: str | None = None,
        stock_symbol: str | None = None,
        exchange: str = "",
        board: str = "",
        aliases: list[str] | None = None,
        is_listed: bool = True,
        region: str = "",
        branch_name: str = "",
        gb_industry: tuple[str, str, str, str] = ("", "", "", ""),
        qualifications: dict[str, Any] | None = None,
    ) -> int:
        cc = str(credit_code or "").strip() or None
        sc = str(stock_code or "").strip().split(".")[0] or None
        sym = str(stock_symbol or "").strip() or None
        full = str(full_name or "").strip() or str(short_name or "").strip()
        short = str(short_name or "").strip() or full
        now = utc_now()
        aliases_json = json.dumps(aliases or [], ensure_ascii=False)
        qual_json = json.dumps(qualifications or {}, ensure_ascii=False)

        existing = None
        if sc:
            existing = conn.execute("SELECT company_id FROM fr_company WHERE stock_code = ?", (sc,)).fetchone()
        if existing is None and cc:
            existing = conn.execute("SELECT company_id FROM fr_company WHERE credit_code = ?", (cc,)).fetchone()
        if existing is None and full:
            existing = conn.execute("SELECT company_id FROM fr_company WHERE full_name = ?", (full,)).fetchone()

        if existing:
            cid = int(existing["company_id"])
            conn.execute(
                """
                UPDATE fr_company SET
                  credit_code         = COALESCE(?, credit_code),
                  stock_code          = COALESCE(?, stock_code),
                  stock_symbol        = COALESCE(?, stock_symbol),
                  exchange            = CASE WHEN ? <> '' THEN ? ELSE exchange END,
                  board               = CASE WHEN ? <> '' THEN ? ELSE board END,
                  short_name          = ?,
                  full_name           = ?,
                  aliases_json        = CASE WHEN ? <> '[]' THEN ? ELSE aliases_json END,
                  is_listed           = ?,
                  region              = CASE WHEN ? <> '' THEN ? ELSE region END,
                  branch_name         = CASE WHEN ? <> '' THEN ? ELSE branch_name END,
                  gb_industry_l1      = CASE WHEN ? <> '' THEN ? ELSE gb_industry_l1 END,
                  gb_industry_l2      = CASE WHEN ? <> '' THEN ? ELSE gb_industry_l2 END,
                  gb_industry_l3      = CASE WHEN ? <> '' THEN ? ELSE gb_industry_l3 END,
                  gb_industry_l4      = CASE WHEN ? <> '' THEN ? ELSE gb_industry_l4 END,
                  qualifications_json = CASE WHEN ? <> '{}' THEN ? ELSE qualifications_json END,
                  updated_at          = ?
                WHERE company_id = ?
                """,
                (
                    cc, sc, sym,
                    exchange, exchange,
                    board, board,
                    short, full,
                    aliases_json, aliases_json,
                    1 if is_listed else 0,
                    region, region,
                    branch_name, branch_name,
                    gb_industry[0], gb_industry[0],
                    gb_industry[1], gb_industry[1],
                    gb_industry[2], gb_industry[2],
                    gb_industry[3], gb_industry[3],
                    qual_json, qual_json,
                    now, cid,
                ),
            )
            return cid

        cur = conn.execute(
            """
            INSERT INTO fr_company(
              credit_code, stock_code, stock_symbol, exchange, board,
              short_name, full_name, aliases_json, is_listed,
              region, branch_name,
              gb_industry_l1, gb_industry_l2, gb_industry_l3, gb_industry_l4,
              qualifications_json, created_at, updated_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                cc, sc, sym, exchange, board,
                short, full, aliases_json, 1 if is_listed else 0,
                region, branch_name,
                gb_industry[0], gb_industry[1], gb_industry[2], gb_industry[3],
                qual_json, now, now,
            ),
        )
        return int(cur.lastrowid)

    def upsert_company(self, **kwargs: Any) -> int:
        with self._write_tx() as conn:
            cid = self._upsert_company_in_conn(conn, **kwargs)
            self._refresh_fts_rows(conn, company_id=cid)
        self._invalidate()
        return cid

    def _upsert_company_chain_in_conn(
        self,
        conn: sqlite3.Connection,
        company_id: int,
        chain_code: str,
        *,
        is_primary: bool = True,
        level1_segment: str = "",
        level2_segment: str = "",
        level3_segment: str = "",
        tier: str = "",
        cross_label: str = "",
        source_list: str = "",
    ) -> None:
        code = normalize_chain_code(chain_code)
        now = utc_now()
        if is_primary:
            conn.execute(
                "UPDATE fr_company_chain SET is_primary = 0 WHERE company_id = ? AND chain_code <> ?",
                (int(company_id), code),
            )
        conn.execute(
            """
            INSERT INTO fr_company_chain(
              company_id, chain_code, is_primary,
              level1_segment, level2_segment, level3_segment,
              tier, cross_label, source_list, updated_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(company_id, chain_code) DO UPDATE SET
              is_primary     = excluded.is_primary,
              level1_segment = excluded.level1_segment,
              level2_segment = excluded.level2_segment,
              level3_segment = excluded.level3_segment,
              tier           = excluded.tier,
              cross_label    = excluded.cross_label,
              source_list    = excluded.source_list,
              updated_at     = excluded.updated_at
            """,
            (
                int(company_id),
                code,
                1 if is_primary else 0,
                str(level1_segment or "").strip(),
                str(level2_segment or "").strip(),
                str(level3_segment or "").strip(),
                str(tier or "").strip(),
                str(cross_label or "").strip(),
                str(source_list or "").strip(),
                now,
            ),
        )

    def upsert_company_chain(self, company_id: int, chain_code: str, **kwargs: Any) -> None:
        with self._write_tx() as conn:
            self._upsert_company_chain_in_conn(conn, company_id, chain_code, **kwargs)
            self._refresh_fts_rows(conn, company_id=company_id)
        self._invalidate()

    def replace_company_chains(self, company_id: int, memberships: list[dict[str, Any]]) -> None:
        """原子替换单户企业的全部产业链主归属与跨链记录（避免旧归属残留）。"""
        with self._write_tx() as conn:
            conn.execute("DELETE FROM fr_company_chain WHERE company_id = ?", (int(company_id),))
            for m in memberships:
                self._upsert_company_chain_in_conn(
                    conn,
                    company_id,
                    m["chain_code"],
                    is_primary=bool(m.get("is_primary", True)),
                    level1_segment=m.get("level1_segment", ""),
                    level2_segment=m.get("level2_segment", ""),
                    level3_segment=m.get("level3_segment", ""),
                    tier=m.get("tier", ""),
                    cross_label=m.get("cross_label", ""),
                    source_list=m.get("source_list", ""),
                )
            self._refresh_fts_rows(conn, company_id=company_id)
        self._invalidate()

    def _create_batch_in_conn(
        self,
        conn: sqlite3.Connection,
        *,
        file_name: str,
        company_id: int | None = None,
        template_ver: str = "basic_20261201",
        raw_bytes: bytes | None = None,
        store_blob: bool = False,
        file_size: int | None = None,
        file_sha256: str = "",
        status: str = "success",
        summary: dict[str, Any] | None = None,
        operator: str = "system",
    ) -> int:
        blob = bytes(raw_bytes) if (store_blob and raw_bytes is not None) else None
        size = file_size if file_size is not None else (len(raw_bytes) if raw_bytes is not None else 0)
        sha = file_sha256 or (hashlib.sha256(raw_bytes).hexdigest() if raw_bytes is not None else "")
        cur = conn.execute(
            """
            INSERT INTO fr_import_batch(
              company_id, template_ver, file_name, file_size, file_sha256,
              raw_blob, status, summary_json, operator, imported_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?)
            """,
            (
                int(company_id) if company_id is not None else None,
                template_ver,
                str(file_name or "未命名模板.xlsx"),
                int(size),
                sha,
                sqlite3.Binary(blob) if blob is not None else None,
                status,
                json.dumps(summary or {}, ensure_ascii=False),
                operator,
                utc_now(),
            ),
        )
        return int(cur.lastrowid)

    def create_import_batch(self, **kwargs: Any) -> int:
        with self._write_tx() as conn:
            return self._create_batch_in_conn(conn, **kwargs)

    def upsert_statement_note(self, company_id: int, sheet_type: str, note_text: str) -> None:
        with self._write_tx() as conn:
            conn.execute(
                """
                INSERT INTO fr_statement_note(company_id, sheet_type, note_text, updated_at)
                VALUES(?,?,?,?)
                ON CONFLICT(company_id, sheet_type) DO UPDATE SET
                  note_text  = excluded.note_text,
                  updated_at = excluded.updated_at
                """,
                (int(company_id), sheet_type, str(note_text or "").strip(), utc_now()),
            )
        self._invalidate()

    _OPTIONAL_EXT_COLS: frozenset[str] = frozenset(
        {
            "parent_equity",
            "current_portion_noncurrent_liab",
            "bonds_payable",
            "depreciation",
            "amortization",
        }
    )

    def _upsert_statement_row_in_conn(
        self,
        conn: sqlite3.Connection,
        table: str,
        allowed_cols: tuple[str, ...],
        company_id: int,
        period_code: str,
        scope: str,
        values: dict[str, Any],
        *,
        batch_id: int | None = None,
    ) -> None:
        p_code, fiscal_year, period_type = parse_period_code(period_code)
        if scope not in SCOPE_WHITELIST:
            raise ValueError(f"非法主体口径 scope: {scope!r}")
        now = utc_now()
        cleaned = {col: to_float(values.get(col)) for col in allowed_cols}
        cols = ["company_id", "period_code", "fiscal_year", "period_type", "scope", *allowed_cols, "batch_id", "updated_at"]
        placeholders = ",".join("?" for _ in cols)
        # 标准模板列严格覆盖；5 个模板外可选扩展列在纯模板覆盖且新值为 NULL 时保留已有补录值
        col_updates = [
            (
                f"{col} = COALESCE(excluded.{col}, {table}.{col})"
                if col in self._OPTIONAL_EXT_COLS
                else f"{col} = excluded.{col}"
            )
            for col in allowed_cols
        ]
        update_clause = ", ".join(
            col_updates
            + [
                "fiscal_year = excluded.fiscal_year",
                "period_type = excluded.period_type",
                "batch_id = excluded.batch_id",
                "updated_at = excluded.updated_at",
            ]
        )
        params = [
            int(company_id),
            p_code,
            fiscal_year,
            period_type,
            scope,
            *(cleaned[col] for col in allowed_cols),
            batch_id,
            now,
        ]
        conn.execute(
            f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({placeholders}) "
            f"ON CONFLICT(company_id, period_code, scope) DO UPDATE SET {update_clause}",
            params,
        )

    def upsert_balance_sheet(
        self, company_id: int, period_code: str, scope: str, values: dict[str, Any], *, batch_id: int | None = None
    ) -> None:
        with self._write_tx() as conn:
            self._upsert_statement_row_in_conn(
                conn, "fr_balance_sheet", BS_ALL_COLS, company_id, period_code, scope, values, batch_id=batch_id
            )
            self._refresh_kpi_rows(conn, company_id=company_id)
        self._invalidate()

    def upsert_income_statement(
        self, company_id: int, period_code: str, scope: str, values: dict[str, Any], *, batch_id: int | None = None
    ) -> None:
        with self._write_tx() as conn:
            self._upsert_statement_row_in_conn(
                conn, "fr_income_statement", IS_ALL_COLS, company_id, period_code, scope, values, batch_id=batch_id
            )
            self._refresh_kpi_rows(conn, company_id=company_id)
        self._invalidate()

    def upsert_cash_flow(
        self, company_id: int, period_code: str, scope: str, values: dict[str, Any], *, batch_id: int | None = None
    ) -> None:
        with self._write_tx() as conn:
            self._upsert_statement_row_in_conn(
                conn, "fr_cash_flow", CF_ALL_COLS, company_id, period_code, scope, values, batch_id=batch_id
            )
            self._refresh_kpi_rows(conn, company_id=company_id)
        self._invalidate()

    def _replace_rev_comp_in_conn(
        self,
        conn: sqlite3.Connection,
        company_id: int,
        rows: list[dict[str, Any]],
        *,
        dim_type: str = "product",
        batch_id: int | None = None,
        append_periods: bool = False,
    ) -> None:
        now = utc_now()
        if not append_periods:
            conn.execute(
                "DELETE FROM fr_revenue_composition WHERE company_id = ? AND dim_type = ?",
                (int(company_id), dim_type),
            )
        batch_params = []
        for idx, item in enumerate(composition_rows(rows)):
            p_code, fiscal_year, period_type = parse_period_code(item["period_code"])
            batch_params.append(
                (
                    int(company_id),
                    p_code,
                    fiscal_year,
                    period_type,
                    dim_type,
                    item["product_name"],
                    item["product_seq"],
                    to_float(item.get("revenue")),
                    to_float(item.get("revenue_share")),
                    to_float(item.get("cost")),
                    to_float(item.get("gross_profit")),
                    to_float(item.get("gross_margin")),
                    to_float(item.get("gross_profit_share")),
                    int(item["display_order"]) if item.get("display_order") is not None else idx,
                    1 if item.get("is_unfilled") else 0,
                    str(item.get("caliber_flag") or ""),
                    batch_id,
                    now,
                )
            )
        if batch_params:
            conn.executemany(
                """
                INSERT INTO fr_revenue_composition(
                  company_id, period_code, fiscal_year, period_type, dim_type,
                  product_name, product_seq, revenue, revenue_share, cost,
                  gross_profit, gross_margin, gross_profit_share,
                  display_order, is_unfilled, caliber_flag, batch_id, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                batch_params,
            )

    def supplement_revenue_periods(self, company_id, products, regions):
        """无人值守补数仅允许添加该维度尚不存在的期次，避免绕过导入复核。"""
        with self._write_tx() as conn:
            counts = []
            for dim, rows in (("product", products), ("region", regions)):
                existing = {r[0] for r in conn.execute(
                    "SELECT DISTINCT period_code FROM fr_revenue_composition WHERE company_id=? AND dim_type=?",
                    (company_id, dim),
                )}
                missing = [r for r in rows if parse_period_code(r["period_code"])[0] not in existing]
                if missing:
                    self._replace_rev_comp_in_conn(conn, company_id, missing, dim_type=dim, append_periods=True)
                counts.append(len(missing))
            if any(counts):
                self._compute_recon_in_conn(conn, company_id)
        return tuple(counts)

    def replace_revenue_composition(
        self, company_id: int, rows: list[dict[str, Any]], *, dim_type: str = "product", batch_id: int | None = None
    ) -> None:
        with self._write_tx() as conn:
            self._replace_rev_comp_in_conn(conn, company_id, rows, dim_type=dim_type, batch_id=batch_id)
            if dim_type == "product":
                self._compute_recon_in_conn(conn, company_id, batch_id=batch_id)
        self._invalidate()

    def _compute_recon_in_conn(
        self, conn: sqlite3.Connection, company_id: int, *, batch_id: int | None = None
    ) -> list[dict[str, Any]]:
        cid = int(company_id)
        now = utc_now()
        results: list[dict[str, Any]] = []

        def add_check(period_code: str, scope: str, code: str, lhs: float | None, rhs: float | None) -> None:
            group, desc = RECONCILIATION_RULES[code]
            if lhs is None or rhs is None:
                status, diff = "insufficient", None
            else:
                diff = lhs - rhs
                status = _classify_diff(diff)
            results.append(
                {
                    "period_code": period_code,
                    "scope": scope,
                    "check_code": code,
                    "check_group": group,
                    "rule_desc": desc,
                    "lhs_val": rnd(lhs, 6),
                    "rhs_val": rnd(rhs, 6),
                    "diff_val": rnd(diff, 6),
                    "status": status,
                }
            )

        bs_rows = conn.execute(
            """
            SELECT period_code, scope, total_assets, net_assets,
                   current_assets_total, noncurrent_assets_total,
                   current_liabilities_total, noncurrent_liabilities_total
            FROM fr_balance_sheet
            WHERE company_id = ?
            """,
            (cid,),
        ).fetchall()
        is_rows = conn.execute(
            """
            SELECT period_code, scope, revenue, cost_of_revenue, gross_profit,
                   core_operating_profit, noncore_operating_items, operating_profit,
                   nonoperating_income, nonoperating_expense, total_profit
            FROM fr_income_statement
            WHERE company_id = ?
            """,
            (cid,),
        ).fetchall()
        cf_rows = conn.execute(
            """
            SELECT period_code, scope,
                   operating_net_cashflow, operating_cash_in_total, operating_cash_out_total,
                   investing_net_cashflow, investing_cash_in_total, investing_cash_out_total,
                   financing_net_cashflow, financing_cash_in_total, financing_cash_out_total
            FROM fr_cash_flow
            WHERE company_id = ?
            """,
            (cid,),
        ).fetchall()
        rev_rows = conn.execute(
            """
            SELECT period_code, revenue, cost, gross_profit, gross_margin, gross_profit_share
            FROM fr_revenue_composition
            WHERE company_id = ? AND dim_type = 'product' AND is_unfilled = 0
            """,
            (cid,),
        ).fetchall()

        is_by_key = {(r["period_code"], r["scope"]): r for r in is_rows}
        rev_by_period: dict[str, list[sqlite3.Row]] = {}
        for r in rev_rows:
            rev_by_period.setdefault(r["period_code"], []).append(r)

        for r in bs_rows:
            p, sc = r["period_code"], r["scope"]
            if p == "2022" and (p, sc) not in is_by_key:
                continue
            ca, nca, ta = r["current_assets_total"], r["noncurrent_assets_total"], r["total_assets"]
            add_check(p, sc, "bs_assets_sum", (ca + nca) if (ca is not None and nca is not None) else None, ta)
            cl, ncl, na = r["current_liabilities_total"], r["noncurrent_liabilities_total"], r["net_assets"]
            lhs = (cl + ncl) if (cl is not None and ncl is not None) else None
            rhs = (ta - na) if (ta is not None and na is not None) else None
            add_check(p, sc, "bs_liab_sum", lhs, rhs)

        for r in is_rows:
            p, sc = r["period_code"], r["scope"]
            nc, op, core = r["noncore_operating_items"], r["operating_profit"], r["core_operating_profit"]
            add_check(p, sc, "is_noncore_match", nc, (op - core) if (op is not None and core is not None) else None)
            tp, noi, noe = r["total_profit"], r["nonoperating_income"], r["nonoperating_expense"]
            rhs_tp = (op + (noi or 0.0) - (noe or 0.0)) if (op is not None and (noi is not None or noe is not None)) else None
            add_check(p, sc, "is_total_profit", tp, rhs_tp)

        all_rev_periods = sorted({r["period_code"] for r in is_rows if r["scope"] == "consolidated"} | set(rev_by_period.keys()))
        for p in all_rev_periods:
            is_r = is_by_key.get((p, "consolidated"))
            lines = rev_by_period.get(p) or []
            revs = [x["revenue"] for x in lines if x["revenue"] is not None]
            costs = [x["cost"] for x in lines if x["cost"] is not None]
            gps = [x["gross_profit"] for x in lines if x["gross_profit"] is not None]
            gp_shares = [x["gross_profit_share"] for x in lines if x["gross_profit_share"] is not None]

            add_check(p, "consolidated", "is_rev_sum", is_r["revenue"] if is_r else None, sum(revs) if revs else None)
            add_check(p, "consolidated", "is_cost_sum", is_r["cost_of_revenue"] if is_r else None, sum(costs) if costs else None)
            add_check(p, "consolidated", "is_gp_sum", is_r["gross_profit"] if is_r else None, sum(gps) if gps else None)

            gp_diffs = [
                x["gross_profit"] - (x["revenue"] - x["cost"])
                for x in lines
                if x["gross_profit"] is not None and x["revenue"] is not None and x["cost"] is not None
            ]
            add_check(p, "consolidated", "rev_line_gp", max(gp_diffs, key=abs) if gp_diffs else None, 0.0 if gp_diffs else None)

            gm_diffs = [
                x["gross_margin"] - (x["gross_profit"] / x["revenue"])
                for x in lines
                if x["gross_margin"] is not None
                and x["gross_profit"] is not None
                and x["revenue"] is not None
                and abs(x["revenue"]) > 1e-12
            ]
            add_check(p, "consolidated", "rev_line_gm", max(gm_diffs, key=abs) if gm_diffs else None, 0.0 if gm_diffs else None)
            add_check(p, "consolidated", "rev_gp_share_sum", sum(gp_shares) if gp_shares else None, 1.0 if gp_shares else None)

        for r in cf_rows:
            p, sc = r["period_code"], r["scope"]
            for code, net_col, in_col, out_col in (
                ("cf_operating_net", "operating_net_cashflow", "operating_cash_in_total", "operating_cash_out_total"),
                ("cf_investing_net", "investing_net_cashflow", "investing_cash_in_total", "investing_cash_out_total"),
                ("cf_financing_net", "financing_net_cashflow", "financing_cash_in_total", "financing_cash_out_total"),
            ):
                net_v, in_v, out_v = r[net_col], r[in_col], r[out_col]
                rhs = (in_v - out_v) if (in_v is not None and out_v is not None) else None
                add_check(p, sc, code, net_v, rhs)

        conn.execute("DELETE FROM fr_reconciliation_check WHERE company_id = ?", (cid,))
        if results:
            conn.executemany(
                """
                INSERT INTO fr_reconciliation_check(
                  company_id, period_code, scope, check_code, check_group,
                  rule_desc, lhs_val, rhs_val, diff_val, status, batch_id, checked_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                [
                    (
                        cid,
                        item["period_code"],
                        item["scope"],
                        item["check_code"],
                        item["check_group"],
                        item["rule_desc"],
                        item["lhs_val"],
                        item["rhs_val"],
                        item["diff_val"],
                        item["status"],
                        batch_id,
                        now,
                    )
                    for item in results
                ],
            )
        return results

    def compute_and_store_reconciliation(self, company_id: int, *, batch_id: int | None = None) -> list[dict[str, Any]]:
        with self._write_tx() as conn:
            res = self._compute_recon_in_conn(conn, company_id, batch_id=batch_id)
        self._invalidate()
        return res

    @staticmethod
    def _report_review(conn, source):
        fields = {"bs": BS_ALL_COLS, "is": IS_ALL_COLS, "cf": CF_ALL_COLS}
        labels = {row[-1]: row[0] for row in BS_DISPLAY_SPEC + IS_DISPLAY_SPEC + CF_DISPLAY_SPEC}
        labels.update(parent_equity="归母净资产", current_portion_noncurrent_liab="一年内到期的非流动负债",
                      bonds_payable="应付债券", depreciation="折旧", amortization="摊销")
        return ReportReview(conn, source, fields, labels, to_float)

    def _write_report(self, conn, cid, parsed, batch_id, extra_region_rows=None):
        now = utc_now()
        for sheet_type, note_text in (parsed.get("notes") or {}).items():
            if note_text:
                conn.execute(
                    """
                    INSERT INTO fr_statement_note(company_id, sheet_type, note_text, updated_at)
                    VALUES(?,?,?,?)
                    ON CONFLICT(company_id, sheet_type) DO UPDATE SET
                      note_text = excluded.note_text, updated_at = excluded.updated_at
                    """,
                    (cid, sheet_type, note_text, now),
                )

        for (p_code, scope), vals in (parsed.get("bs") or {}).items():
            self._upsert_statement_row_in_conn(
                conn, "fr_balance_sheet", BS_ALL_COLS, cid, p_code, scope, vals, batch_id=batch_id
            )
        for (p_code, scope), vals in (parsed.get("is") or {}).items():
            self._upsert_statement_row_in_conn(
                conn, "fr_income_statement", IS_ALL_COLS, cid, p_code, scope, vals, batch_id=batch_id
            )
        for (p_code, scope), vals in (parsed.get("cf") or {}).items():
            self._upsert_statement_row_in_conn(
                conn, "fr_cash_flow", CF_ALL_COLS, cid, p_code, scope, vals, batch_id=batch_id
            )

        if parsed.get("rev_prod_rows") is not None:
            self._replace_rev_comp_in_conn(conn, cid, parsed["rev_prod_rows"], dim_type="product", batch_id=batch_id)
        if extra_region_rows is not None:
            self._replace_rev_comp_in_conn(conn, cid, extra_region_rows, dim_type="region", batch_id=batch_id)

    def restore_report_version(self, batch_id: int) -> dict[str, Any]:
        """仅恢复被此批更新过的已有报表，不改变本批新增企业或任何链归属。"""
        with self._write_tx() as conn:
            ids = restore_version(conn, batch_id, utc_now())
            for cid in ids:
                self._compute_recon_in_conn(conn, cid)
                self._refresh_kpi_rows(conn, company_id=cid)
        return {"batchId": batch_id, "restored": len(ids)}

    def save_parsed_workbook(
        self,
        parsed: dict[str, Any],
        *,
        company_meta: dict[str, Any],
        chain_memberships: list[dict[str, Any]],
        file_name: str,
        raw_bytes: bytes | None = None,
        store_blob: bool = False,
        operator: str = "system",
        extra_region_rows: list[dict[str, Any]] | None = None,
        replace_memberships: bool = False,
        review_token: str = "",
        allow_product_removals: bool = False,
    ) -> dict[str, Any]:
        """单事务（BEGIN IMMEDIATE）落库整份五页基础分析表，同步刷新物化 KPI、FTS5 与 13 条勾稽。"""
        with self._write_tx() as conn:
            if operator in ("http_upload", "workbook_update"):
                company_meta = _WorkbookCompanies(conn).resolve({"company_meta": company_meta, "fileName": file_name})
            cid = self._upsert_company_in_conn(conn, **company_meta)
            if replace_memberships and chain_memberships:
                conn.execute("DELETE FROM fr_company_chain WHERE company_id = ?", (cid,))
            for membership in chain_memberships:
                chain = normalize_chain_code(membership["chain_code"])
                if operator == "http_upload" and not conn.execute(
                    "SELECT 1 FROM fr_chain WHERE chain_code=?", (chain,)
                ).fetchone():
                    self.upsert_chain(chain, name=f"{chain}产业链", short_name=chain, status="active")
                self._upsert_company_chain_in_conn(conn, cid, **membership)

            review = self._report_review(conn, [
                "single", file_name, hashlib.sha256(raw_bytes or b"").hexdigest(), company_meta, chain_memberships,
            ])
            planned, region_rows = review.prepare(cid, parsed, extra_region_rows)
            review.validate(review_token, allow_product_removals)
            batch_id = self._create_batch_in_conn(
                conn,
                file_name=file_name,
                company_id=cid,
                template_ver=str(parsed.get("templateVer") or "basic_20261201"),
                raw_bytes=raw_bytes,
                store_blob=store_blob,
                operator=operator,
                summary={
                    "templateVer": parsed.get("templateVer") or "basic_20261201",
                    "periods": sorted({p for p, _ in parsed.get("bs", {}).keys()}),
                    "productRows": len(parsed.get("rev_prod_rows", [])),
                },
            )

            self._write_report(conn, cid, planned, batch_id, region_rows)
            version_count = review.record(batch_id)
            checks = self._compute_recon_in_conn(conn, cid, batch_id=batch_id)
            self._refresh_kpi_rows(conn, company_id=cid)
            self._refresh_fts_rows(conn, company_id=cid)

        self._invalidate()
        return {
            "companyId": cid,
            "batchId": batch_id,
            "versionCount": version_count,
            "reviewCounts": review.counts,
            "checksTotal": len(checks),
            "checksPassed": sum(1 for c in checks if c["status"] in ("pass", "precision_match")),
        }

    def _cleanup_orphans_and_primaries_in_conn(
        self, conn: sqlite3.Connection, candidate_cids: list[int] | set[int]
    ) -> tuple[int, list[int]]:
        """清理不再归属任何产业链的孤儿企业，并确保仍留在其他链的企业有唯一主归属。"""
        cids = sorted({int(c) for c in candidate_cids if c is not None})
        if not cids:
            return 0, []
        remaining_rows: list[sqlite3.Row] = []
        for chunk in _iter_chunks(cids):
            placeholders = ",".join("?" for _ in chunk)
            remaining_rows.extend(
                conn.execute(
                    f"""
                    SELECT company_id, chain_code, is_primary
                    FROM fr_company_chain
                    WHERE company_id IN ({placeholders})
                    ORDER BY company_id ASC, is_primary DESC, chain_code ASC
                    """,
                    chunk,
                ).fetchall()
            )

        chains_by_cid: dict[int, list[sqlite3.Row]] = {}
        for r in remaining_rows:
            chains_by_cid.setdefault(int(r["company_id"]), []).append(r)

        orphan_cids: list[int] = []
        promoted_cids: list[int] = []
        for cid in cids:
            rows = chains_by_cid.get(cid) or []
            if not rows:
                orphan_cids.append(cid)
                continue
            if not any(int(r["is_primary"]) == 1 for r in rows):
                conn.execute(
                    "UPDATE fr_company_chain SET is_primary = 1 WHERE company_id = ? AND chain_code = ?",
                    (cid, rows[0]["chain_code"]),
                )
                promoted_cids.append(cid)

        for chunk in _iter_chunks(orphan_cids):
            op = ",".join("?" for _ in chunk)
            conn.execute(f"DELETE FROM fr_company_fts WHERE company_id IN ({op})", chunk)
            conn.execute(f"DELETE FROM fr_company WHERE company_id IN ({op})", chunk)

        for cid in promoted_cids:
            self._refresh_fts_rows(conn, company_id=cid)

        return len(orphan_cids), promoted_cids

    def replace_chain_workbooks(
        self,
        chain_code: str,
        items: list[dict[str, Any]],
        *,
        chain_meta: dict[str, Any] | None = None,
        zip_file_name: str = "",
        zip_file_size: int = 0,
        zip_file_sha256: str = "",
        skipped_count: int = 0,
        failed_count: int = 0,
        operator: str = "admin_zip_replace",
        review_token: str = "",
        allow_product_removals: bool = False,
        allow_company_removals: bool = False,
    ) -> dict[str, Any]:
        """替换目标链名册，移除任何企业或变更共享报表都需复核后才可提交。"""
        if failed_count:
            raise ValueError("存在解析失败的工作簿，整包未写入。请修复后重新上传。")
        code = normalize_chain_code(chain_code)
        if not code:
            raise ValueError("chain_code 不能为空")
        if not items:
            raise ValueError("待入库的财报数据为空，已中止替换以保护原数据")

        total_checks = 0
        passed_checks = 0
        written_cids: list[int] = []

        with self._write_tx() as conn:
            # 确保目标产业链目录行存在
            existing_chain = conn.execute(
                "SELECT chain_code FROM fr_chain WHERE chain_code = ?", (code,)
            ).fetchone()
            if not existing_chain:
                meta = chain_meta or {}
                now_ts = utc_now()
                conn.execute(
                    """
                    INSERT INTO fr_chain(
                      chain_code, atlas_group_id, name, short_name, en_label, tagline,
                      color_token, status, pool_total, listed_target, sort_order, updated_at
                    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        code,
                        meta.get("atlas_group_id"),
                        meta.get("name") or f"{code}产业链",
                        meta.get("short_name") or code,
                        meta.get("en_label") or "",
                        meta.get("tagline") or "",
                        meta.get("color_token") or "--chart-1",
                        "active",
                        int(meta.get("pool_total") or 0),
                        int(meta.get("listed_target") or 0),
                        int(meta.get("sort_order") or 100),
                        now_ts,
                    ),
                )

                if meta.get("levels"):
                    self.replace_chain_skeleton(code, meta["levels"])

            # 记录替换前属于本链的企业，用于替换后清理孤儿企业
            prev_rows = conn.execute(
                "SELECT company_id FROM fr_company_chain WHERE chain_code = ?", (code,)
            ).fetchall()
            prev_cids = {int(r["company_id"]) for r in prev_rows}

            # 仅解除目标产业链的归属关系，绝不动其他产业链
            conn.execute("DELETE FROM fr_company_chain WHERE chain_code = ?", (code,))

            periods_seen: set[str] = set()
            for item in items:
                parsed = item["parsed"]
                periods_seen.update(p for p, _ in (parsed.get("bs") or {}).keys())
                periods_seen.update(p for p, _ in (parsed.get("is") or {}).keys())

            batch_id = self._create_batch_in_conn(
                conn,
                file_name=zip_file_name or f"{code}_finreport_batch.zip",
                company_id=None,
                template_ver="zip_batch_replace",
                raw_bytes=None,
                store_blob=False,
                file_size=int(zip_file_size or 0),
                file_sha256=str(zip_file_sha256 or ""),
                status="success",
                summary={
                    "chainCode": code,
                    "mode": "replace",
                    "succeeded": len(items),
                    "skipped": int(skipped_count),
                    "failed": int(failed_count),
                    "periods": sorted(periods_seen),
                },
                operator=operator,
            )

            review = self._report_review(conn, ["zip", code, zip_file_name, zip_file_sha256, sorted(prev_cids)])
            plans = {}
            companies = _WorkbookCompanies(conn)
            for item in items:
                parsed = item["parsed"]
                company_meta = companies.resolve(item)
                membership = item.get("membership") or {}

                cid = self._upsert_company_in_conn(conn, **company_meta)
                written_cids.append(cid)

                # 若该企业已在其他链有主归属，则本链挂为非主归属，避免抢占或触发唯一索引冲突
                other_primary = conn.execute(
                    "SELECT 1 FROM fr_company_chain WHERE company_id = ? AND chain_code <> ? AND is_primary = 1",
                    (cid, code),
                ).fetchone()
                is_primary = other_primary is None
                self._upsert_company_chain_in_conn(
                    conn,
                    cid,
                    code,
                    is_primary=is_primary,
                    level1_segment=membership.get("level1_segment", ""),
                    level2_segment=membership.get("level2_segment", ""),
                    level3_segment=membership.get("level3_segment", ""),
                    tier=membership.get("tier") or "上市企业",
                    cross_label=membership.get("cross_label", ""),
                    source_list=membership.get("source_list") or zip_file_name,
                )

                plans[cid], _ = review.prepare(cid, parsed)

            removed = prev_cids - set(written_cids)
            review.validate(
                review_token, allow_product_removals, chain_code=code, removed_ids=removed,
                allow_company_removals=allow_company_removals,
            )
            for cid, plan in plans.items():
                self._write_report(conn, cid, plan, batch_id)
                checks = self._compute_recon_in_conn(conn, cid, batch_id=batch_id)
                total_checks += len(checks)
                passed_checks += sum(1 for c in checks if c["status"] in ("pass", "precision_match"))

            # 清理不再归属任何产业链的旧企业，并为保留的跨链企业修补主归属
            removed_orphans, _ = self._cleanup_orphans_and_primaries_in_conn(conn, removed)

            # 刷新所有本次写入企业的物化 KPI 与 FTS5 索引
            for cid in sorted(set(written_cids)):
                self._refresh_kpi_rows(conn, company_id=cid)
                self._refresh_fts_rows(conn, company_id=cid)

            version_count = review.record(batch_id)
            # 控制批次审计表体积：仅保留最近 MAX_RETAINED_BATCHES 条批次记录（外键 ON DELETE SET NULL）
            conn.execute(
                """
                DELETE FROM fr_import_batch
                WHERE batch_id NOT IN (
                  SELECT batch_id FROM fr_import_batch ORDER BY batch_id DESC LIMIT ?
                )
                """,
                (MAX_RETAINED_BATCHES,),
            )

        return {
            "chainCode": code,
            "batchId": batch_id,
            "companyCount": len(set(written_cids)),
            "versionCount": version_count,
            "reviewCounts": review.counts,
            "checksTotal": total_checks,
            "checksPassed": passed_checks,
            "unlinked": len(removed),
            "removedOrphans": removed_orphans,
            "periods": sorted(periods_seen),
        }

    def clear_chain_finreports(self, chain_code: str) -> dict[str, Any]:
        """清空目标产业链的全部财报归属，仅级联删除不再归属任何其他链的孤儿企业。"""
        code = normalize_chain_code(chain_code)
        if not code:
            raise ValueError("chain_code 不能为空")
        with self._write_tx() as conn:
            prev_rows = conn.execute(
                "SELECT company_id FROM fr_company_chain WHERE chain_code = ?", (code,)
            ).fetchall()
            prev_cids = [int(r["company_id"]) for r in prev_rows]
            conn.execute("DELETE FROM fr_company_chain WHERE chain_code = ?", (code,))
            removed_orphans, _ = self._cleanup_orphans_and_primaries_in_conn(conn, prev_cids)
        return {
            "chainCode": code,
            "unlinked": len(prev_cids),
            "removedOrphans": removed_orphans,
        }

    def read_chain_admin_summary(self, chain_code: str, year: int = 2025) -> dict[str, Any]:
        """管理面板读取当前产业链的财报入库概览、最近导入批次与已入库企业简表。"""
        code = normalize_chain_code(chain_code)
        with self._read_conn() as conn:
            chain_row = conn.execute(
                "SELECT chain_code, name, short_name FROM fr_chain WHERE chain_code = ?", (code,)
            ).fetchone()

            comp_rows = conn.execute(
                """
                SELECT c.company_id, c.stock_code, c.short_name, c.full_name,
                       cc.level1_segment, cc.level2_segment, cc.updated_at
                FROM fr_company_chain cc
                JOIN fr_company c ON c.company_id = cc.company_id
                WHERE cc.chain_code = ?
                ORDER BY c.stock_code ASC, c.company_id ASC
                """,
                (code,),
            ).fetchall()
            cids = [int(r["company_id"]) for r in comp_rows]

            periods_by_cid: dict[int, list[str]] = {}
            checks_by_cid: dict[int, list[int]] = {}
            all_periods: set[str] = set()
            total_checks = 0
            passed_checks = 0

            for chunk in _iter_chunks(cids):
                placeholders = ",".join("?" for _ in chunk)
                p_rows = conn.execute(
                    f"""
                    SELECT DISTINCT company_id, period_code
                    FROM fr_balance_sheet
                    WHERE company_id IN ({placeholders}) AND scope = 'consolidated'
                    ORDER BY period_code ASC
                    """,
                    chunk,
                ).fetchall()
                for r in p_rows:
                    pc = str(r["period_code"])
                    periods_by_cid.setdefault(int(r["company_id"]), []).append(pc)
                    all_periods.add(pc)

                chk_rows = conn.execute(
                    f"""
                    SELECT company_id,
                           COUNT(*) AS total_cnt,
                           SUM(CASE WHEN status IN ('pass', 'precision_match') THEN 1 ELSE 0 END) AS pass_cnt
                    FROM fr_reconciliation_check
                    WHERE company_id IN ({placeholders})
                    GROUP BY company_id
                    """,
                    chunk,
                ).fetchall()
                for r in chk_rows:
                    t_cnt = int(r["total_cnt"] or 0)
                    p_cnt = int(r["pass_cnt"] or 0)
                    checks_by_cid[int(r["company_id"])] = [p_cnt, t_cnt]
                    total_checks += t_cnt
                    passed_checks += p_cnt

            versions = list_versions(conn, code)
            # 查找最近一次属于当前链的批量导入记录（清空后不再展示旧批次）
            last_batch = None
            if comp_rows:
                batch_rows = conn.execute(
                    """
                    SELECT batch_id, file_name, file_size, status, summary_json, operator, imported_at
                    FROM fr_import_batch
                    WHERE company_id IS NULL
                    ORDER BY batch_id DESC
                    LIMIT 30
                    """
                ).fetchall()
                for br in batch_rows:
                    try:
                        summary = json.loads(br["summary_json"] or "{}")
                    except json.JSONDecodeError:
                        summary = {}
                    if normalize_chain_code(summary.get("chainCode") or "") == code:
                        last_batch = {
                            "batchId": int(br["batch_id"]),
                            "fileName": br["file_name"],
                            "fileSize": int(br["file_size"] or 0),
                            "status": br["status"],
                            "operator": br["operator"],
                            "importedAt": br["imported_at"],
                            "summary": summary,
                        }
                        break

        latest_updated = max((str(r["updated_at"] or "") for r in comp_rows), default="")
        companies_out = []
        for r in comp_rows:
            cid = int(r["company_id"])
            chk = checks_by_cid.get(cid, [0, 0])
            companies_out.append(
                {
                    "id": _report_id(r),
                    "companyId": cid,
                    "stockCode": r["stock_code"] or "",
                    "shortName": r["short_name"],
                    "fullName": r["full_name"],
                    "seg": r["level1_segment"] or "",
                    "subSeg": r["level2_segment"] or "",
                    "periods": periods_by_cid.get(cid, []),
                    "checksPassed": chk[0],
                    "checksTotal": chk[1],
                    "updatedAt": r["updated_at"] or "",
                }
            )

        return {
            "chainCode": code,
            "chainName": chain_row["name"] if chain_row else f"{code}产业链",
            "shortName": chain_row["short_name"] if chain_row else code,
            "companyCount": len(companies_out),
            "periods": sorted(all_periods),
            "checksPassed": passed_checks,
            "checksTotal": total_checks,
            "passRate": round(passed_checks / total_checks, 4) if total_checks else None,
            "latestUpdatedAt": (last_batch["importedAt"] if last_batch else latest_updated) or "",
            "lastBatch": last_batch,
            "versions": versions,
            "companies": companies_out,
        }

    # ========================================================================
    # 辅助装配方法（零 SELECT *，复用统一的 KPI 组装口径）
    # ========================================================================

    def resolve_company_id(self, identifier: str | int) -> int | None:
        raw = f"id:{identifier}" if type(identifier) is int else str(identifier or "").strip()
        if not raw:
            return None
        code = security_code(raw)
        with self._read_conn() as conn:
            if raw.startswith("id:"):
                row = conn.execute(
                    "SELECT company_id FROM fr_company WHERE company_id=?", (_internal_id(raw),)
                ).fetchone()
            elif code:
                row = conn.execute("SELECT company_id FROM fr_company WHERE stock_code=?", (code,)).fetchone()
            else:
                # 仍支持信用代码和工商全称，禁止未命中的证券代码退回到数字主键。
                rows = conn.execute(
                    "SELECT company_id FROM fr_company WHERE credit_code=? OR full_name=? LIMIT 2", (raw, raw)
                ).fetchall()
                row = rows[0] if len(rows) == 1 else None
            return int(row["company_id"]) if row else None

    def _row_to_kpi_summary(
        self, r_y1: sqlite3.Row | None, r_y2: sqlite3.Row | None, r_y3: sqlite3.Row | None
    ) -> dict[str, float | None]:
        def g(row: sqlite3.Row | None, col: str) -> float | None:
            return row[col] if row is not None else None

        rev23, rev24, rev25 = g(r_y1, "revenue"), g(r_y2, "revenue"), g(r_y3, "revenue")
        gp24, gp25 = g(r_y2, "gross_profit"), g(r_y3, "gross_profit")
        np24, np25 = g(r_y2, "net_profit"), g(r_y3, "net_profit")
        pnp24, pnp25 = g(r_y2, "parent_net_profit"), g(r_y3, "parent_net_profit")
        nm24, nm25 = g(r_y2, "net_margin"), g(r_y3, "net_margin")
        gm24, gm25 = g(r_y2, "gross_margin"), g(r_y3, "gross_margin")
        ta24, ta25 = g(r_y2, "total_assets"), g(r_y3, "total_assets")
        eq23, eq24, eq25 = g(r_y1, "net_assets"), g(r_y2, "net_assets"), g(r_y3, "net_assets")
        tl24, tl25 = g(r_y2, "total_liabilities"), g(r_y3, "total_liabilities")
        dr24, dr25 = g(r_y2, "debt_ratio"), g(r_y3, "debt_ratio")
        roe24, roe25 = g(r_y2, "roe_total"), g(r_y3, "roe_total")
        proe24, proe25 = g(r_y2, "roe_parent"), g(r_y3, "roe_parent")
        ocf24, ocf25 = g(r_y2, "ocf"), g(r_y3, "ocf")

        return {
            "rev23": rnd(rev23),
            "rev24": rnd(rev24),
            "rev25": rnd(rev25),
            "revYoy": rnd(rel_chg(rev25, rev24)),
            "gp24": rnd(gp24),
            "gp25": rnd(gp25),
            "np24": rnd(np24),
            "np25": rnd(np25),
            "npYoy": rnd(rel_chg(np25, np24)),
            "parentNp25": rnd(pnp25),
            "parentNpYoy": rnd(rel_chg(pnp25, pnp24)),
            "nm24": rnd(nm24),
            "nm25": rnd(nm25),
            "nmChg": rnd(diff_chg(nm25, nm24)),
            "gm24": rnd(gm24),
            "gm25": rnd(gm25),
            "gmChg": rnd(diff_chg(gm25, gm24)),
            "ta24": rnd(ta24),
            "ta25": rnd(ta25),
            "taYoy": rnd(rel_chg(ta25, ta24)),
            "eq23": rnd(eq23),
            "eq24": rnd(eq24),
            "eq25": rnd(eq25),
            "tl24": rnd(tl24),
            "tl25": rnd(tl25),
            "dr24": rnd(dr24),
            "dr25": rnd(dr25),
            "drChg": rnd(diff_chg(dr25, dr24)),
            "roe24": rnd(roe24),
            "roe25": rnd(roe25),
            "roeChg": rnd(diff_chg(roe25, roe24)),
            "parentRoe25": rnd(proe25),
            "parentRoeChg": rnd(diff_chg(proe25, proe24)),
            "ocf24": rnd(ocf24),
            "ocf25": rnd(ocf25),
            "ocfYoy": rnd(rel_chg(ocf25, ocf24)),
            "coreOp25": rnd(g(r_y3, "core_operating_profit")),
            "rdRate25": rnd(g(r_y3, "rd_rate")),
            "assetTurnover25": rnd(g(r_y3, "asset_turnover")),
            "cashCov25": rnd(g(r_y3, "cash_coverage")),
        }

    def _hydrate_company_cards(
        self,
        conn: sqlite3.Connection,
        company_ids: list[int],
        year: int = 2025,
        *,
        context_chain_code: str | None = None,
    ) -> list[dict[str, Any]]:
        """批量回表装配公司列表卡片（分批 IN 查询防变量超限，杜绝 N+1，零 SELECT *，严格保持传入 ID 顺序）。"""
        if not company_ids:
            return []
        comp_rows: list[sqlite3.Row] = []
        cc_rows: list[sqlite3.Row] = []
        kpi_rows: list[sqlite3.Row] = []
        for chunk in _iter_chunks(company_ids):
            placeholders = ",".join("?" for _ in chunk)
            comp_rows.extend(
                conn.execute(
                    f"""
                    SELECT company_id, credit_code, stock_code, short_name, full_name, board, region
                    FROM fr_company
                    WHERE company_id IN ({placeholders})
                    """,
                    chunk,
                ).fetchall()
            )
            cc_rows.extend(
                conn.execute(
                    f"""
                    SELECT cc.company_id, cc.chain_code, c.short_name AS chain_short, cc.is_primary,
                           cc.level1_segment, cc.level2_segment, cc.level3_segment, cc.tier, cc.cross_label
                    FROM fr_company_chain cc
                    JOIN fr_chain c ON c.chain_code = cc.chain_code
                    WHERE cc.company_id IN ({placeholders})
                    """,
                    chunk,
                ).fetchall()
            )
            kpi_rows.extend(
                conn.execute(
                    f"""
                    SELECT company_id, fiscal_year, revenue, gross_profit, net_profit, parent_net_profit,
                           core_operating_profit, total_assets, net_assets, total_liabilities, ocf,
                           net_margin, gross_margin, debt_ratio, roe_total, roe_parent,
                           rd_rate, asset_turnover, cash_coverage
                    FROM fr_company_period_kpi
                    WHERE company_id IN ({placeholders})
                      AND period_type = 'FY'
                      AND fiscal_year BETWEEN ? AND ?
                    """,
                    [*chunk, year - 2, year],
                ).fetchall()
            )

        comp_by_id = {r["company_id"]: r for r in comp_rows}
        prim_by_id: dict[int, sqlite3.Row] = {}
        ctx_by_id: dict[int, sqlite3.Row] = {}
        cross_by_id: dict[int, list[str]] = {}
        chains_by_id: dict[int, list[str]] = {}
        for r in cc_rows:
            cid = r["company_id"]
            if r["chain_short"]:
                chains_by_id.setdefault(cid, []).append(r["chain_short"])
            if context_chain_code and r["chain_code"] == context_chain_code:
                ctx_by_id[cid] = r
            if r["is_primary"] == 1:
                prim_by_id[cid] = r
            else:
                lbl = r["cross_label"] or (
                    f"{r['chain_short']} · {r['level1_segment']}" if r["level1_segment"] else r["chain_short"]
                )
                cross_by_id.setdefault(cid, []).append(lbl)

        kpi_by_id: dict[int, dict[int, sqlite3.Row]] = {}
        for r in kpi_rows:
            kpi_by_id.setdefault(r["company_id"], {})[r["fiscal_year"]] = r

        items: list[dict[str, Any]] = []
        for cid in company_ids:
            comp = comp_by_id.get(cid)
            if not comp:
                continue
            prim = prim_by_id.get(cid)
            active_cc = ctx_by_id.get(cid) or prim
            sub_parts = (
                [x for x in (active_cc["level2_segment"], active_cc["level3_segment"]) if x] if active_cc else []
            )
            sub_seg = " · ".join(sub_parts) if sub_parts else (active_cc["level1_segment"] if active_cc else "")
            ymap = kpi_by_id.get(cid, {})
            alias = _BSE_ALIASES.get(comp["stock_code"])
            items.append(
                {
                    "id": _report_id(comp),
                    "stockCode": comp["stock_code"] or "",
                    "stockCodeAliases": [alias] if alias else [],
                    "companyId": cid,
                    "creditCode": comp["credit_code"] or "",
                    "name": comp["short_name"],
                    "full": comp["full_name"],
                    "chain": (active_cc["chain_short"] if active_cc else (prim["chain_short"] if prim else "")),
                    "chains": sorted(set(chains_by_id.get(cid, []))),
                    "seg": active_cc["level1_segment"] if active_cc else "",
                    "subSeg": sub_seg,
                    "tier": (active_cc["tier"] if active_cc else "") or "上市企业",
                    "region": comp["region"] or "中国",
                    "board": _report_board(comp),
                    "cross": sorted(set(cross_by_id.get(cid, []))),
                    "kpi": self._row_to_kpi_summary(ymap.get(year - 2), ymap.get(year - 1), ymap.get(year)),
                }
            )
        return items

    # ========================================================================
    # 核心读接口（轻量目录、SQL 下推总览、真分页列表、FTS5 检索、单户深钻、勾稽分页）
    # ========================================================================

    @_pooled_read
    def stats(self) -> dict[str, Any]:
        # /api/health 每进一次助手页都要取一次统计；勾稽表可达数十万行，
        # GROUP BY status 即使有索引也要扫一大截。按数据版本号缓存，写入后自动失效。
        version = self._version
        with self._cache_lock:
            cached = self._stats_cache
        if cached is not None and cached[0] == version:
            return copy.deepcopy(cached[1])
        conn = self._conn()
        chains = conn.execute(
            """
            SELECT c.chain_code, c.short_name, c.name, c.pool_total, c.listed_target,
                   SUM(CASE WHEN cc.is_primary = 1 THEN 1 ELSE 0 END) AS primary_companies,
                   SUM(CASE WHEN cc.is_primary = 0 THEN 1 ELSE 0 END) AS cross_companies
            FROM fr_chain c
            LEFT JOIN fr_company_chain cc ON cc.chain_code = c.chain_code
            WHERE c.status = 'active'
            GROUP BY c.chain_code
            ORDER BY c.sort_order ASC
            """
        ).fetchall()
        total_companies = int(conn.execute("SELECT COUNT(*) FROM fr_company").fetchone()[0])
        periods = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT period_code FROM fr_income_statement ORDER BY fiscal_year ASC, period_type ASC"
            ).fetchall()
        ]
        check_rows = conn.execute(
            "SELECT status, COUNT(*) AS cnt FROM fr_reconciliation_check GROUP BY status"
        ).fetchall()
        result = {
            "dbPath": str(self._path),
            "schemaVersion": self.schema_version(),
            "companies": total_companies,
            "periods": periods,
            "chains": [
                {
                    "code": r["chain_code"],
                    "short": r["short_name"],
                    "name": r["name"],
                    "poolTotal": r["pool_total"],
                    "listedTarget": r["listed_target"],
                    "primaryCompanies": r["primary_companies"] or 0,
                    "crossCompanies": r["cross_companies"] or 0,
                }
                for r in chains
            ],
            "reconciliation": {r["status"]: r["cnt"] for r in check_rows},
        }
        with self._cache_lock:
            if self._version == version:
                self._stats_cache = (version, result)
        return copy.deepcopy(result)

    def _build_chain_segments(
        self,
        conn: sqlite3.Connection,
        *,
        chain_code: str | None,
        include_cross: bool,
        year: int,
    ) -> dict[str, list[dict[str, Any]]]:
        """组装同源于产业链主页的一级 / 二级环节骨架及实时已入库样本数（零 N+1）。"""
        chain_where = "WHERE chain_code = ?" if chain_code else ""
        chain_params: tuple[Any, ...] = (chain_code,) if chain_code else ()

        seg_rows = conn.execute(
            f"""
            SELECT chain_code, segment_name, segment_code, position, note, pool_count, listed_count, sort_order
            FROM fr_chain_segment
            {chain_where}
            ORDER BY sort_order ASC, segment_id ASC
            """,
            chain_params,
        ).fetchall()
        sub_rows = conn.execute(
            f"""
            SELECT chain_code, level1_name, subsegment_name, node_key, code2, note,
                   pool_count, listed_count, sort_order
            FROM fr_chain_subsegment
            {chain_where}
            ORDER BY sort_order ASC, subsegment_id ASC
            """,
            chain_params,
        ).fetchall()

        cc_filters: list[str] = []
        cc_params: list[Any] = [str(year)]
        if chain_code:
            cc_filters.append("cc.chain_code = ?")
            cc_params.append(chain_code)
        if not include_cross:
            cc_filters.append("cc.is_primary = 1")
        cc_where = ("WHERE " + " AND ".join(cc_filters)) if cc_filters else ""

        # 兼容 SQLite 3.24：原实现用 ROW_NUMBER()/COUNT(*) OVER (PARTITION BY ...)，
        # 窗口函数要 3.25 才有。这里只取一次明细（fr_company_chain 千级行），
        # 在 Python 侧完成「按环节分组 + 每组取营收前 2」，语义与原窗口查询一致。
        cover_rows = conn.execute(
            f"""
            SELECT cc.chain_code, cc.level1_segment, cc.level2_segment,
                   c.short_name, c.company_id, k.revenue
            FROM fr_company_chain cc
            JOIN fr_company c ON c.company_id = cc.company_id
            LEFT JOIN fr_company_period_kpi k
              ON k.company_id = cc.company_id AND k.period_code = ? AND k.period_type = 'FY'
            {cc_where}
            """,
            cc_params,
        ).fetchall()

        def rank_cover(part_keys: tuple[str, ...]) -> dict[tuple[str, ...], dict[str, Any]]:
            buckets: dict[tuple[str, ...], list[tuple[Any, int, str]]] = {}
            for r in cover_rows:
                key = tuple(r[k] for k in part_keys)
                buckets.setdefault(key, []).append((r["revenue"], r["company_id"], r["short_name"]))
            ranked: dict[tuple[str, ...], dict[str, Any]] = {}
            for key, items in buckets.items():
                items.sort(key=cover_sort_key)
                ranked[key] = {
                    "coveredCount": len(items),
                    "previewNames": [it[2] for it in items[:2]],
                }
            return ranked

        l1_cov = rank_cover(("chain_code", "level1_segment"))
        # 二级环节：level2_segment 为空的自成一组，原查询用 <> '' 把它整组排除
        l2_cov = {
            key: val
            for key, val in rank_cover(("chain_code", "level1_segment", "level2_segment")).items()
            if key[2] != ""
        }

        children_by_l1: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for sub in sub_rows:
            cov = l2_cov.get(
                (sub["chain_code"], sub["level1_name"], sub["subsegment_name"]),
                {"coveredCount": 0, "previewNames": []},
            )
            children_by_l1.setdefault((sub["chain_code"], sub["level1_name"]), []).append(
                {
                    "name": sub["subsegment_name"],
                    "code": sub["code2"],
                    "nodeKey": sub["node_key"],
                    "note": sub["note"],
                    "count": sub["pool_count"],
                    "listedCount": sub["listed_count"],
                    "coveredCount": cov["coveredCount"],
                    "previewNames": cov["previewNames"],
                }
            )

        segs_by_chain: dict[str, list[dict[str, Any]]] = {}
        for s in seg_rows:
            cov = l1_cov.get((s["chain_code"], s["segment_name"]), {"coveredCount": 0, "previewNames": []})
            kids = children_by_l1.get((s["chain_code"], s["segment_name"]), [])
            segs_by_chain.setdefault(s["chain_code"], []).append(
                {
                    "name": s["segment_name"],
                    "code": s["segment_code"],
                    "position": s["position"],
                    "note": s["note"],
                    "count": s["pool_count"],
                    "listedCount": s["listed_count"],
                    "coveredCount": cov["coveredCount"],
                    "previewNames": cov["previewNames"],
                    "children": kids,
                }
            )
        return segs_by_chain

    def read_chains_meta(self, year: int = 2025) -> dict[str, Any]:
        """轻量产业链目录 + 一二级环节骨架 + Schema（与产业链主页 *-chain.json 同源）。

        缓存未命中时单飞：多个并发冷请求只让一个线程重算，其余等缓存结果，
        避免重复跑多条聚合 SQL。
        """
        cached = self._cached_meta(year)
        if cached is not None:
            return cached
        with self._meta_build_lock:
            cached = self._cached_meta(year)
            if cached is not None:
                return cached
            return self._build_chains_meta(year)

    def _cached_meta(self, year: int) -> dict[str, Any] | None:
        with self._cache_lock:
            cached = self._meta_cache.get(year)
            if cached and cached[0] == self._version:
                return cached[1]
        return None

    @_pooled_read
    def _build_chains_meta(self, year: int = 2025) -> dict[str, Any]:
        with self._cache_lock:
            snap_ver = self._version
        t0 = time.perf_counter()
        conn = self._conn()
        chain_rows = conn.execute(
            """
            SELECT chain_code, atlas_group_id, name, short_name, en_label, tagline,
                   color_token, pool_total, listed_target
            FROM fr_chain
            WHERE status = 'active'
            ORDER BY sort_order ASC
            """
        ).fetchall()
        planned_rows = conn.execute(
            "SELECT name FROM fr_chain WHERE status = 'planned' ORDER BY sort_order ASC"
        ).fetchall()
        total_companies = int(conn.execute("SELECT COUNT(*) FROM fr_company").fetchone()[0])

        chain_counts = {
            r["chain_code"]: (r["primary_cnt"] or 0, r["cross_cnt"] or 0)
            for r in conn.execute(
                """
                SELECT chain_code,
                       SUM(CASE WHEN is_primary = 1 THEN 1 ELSE 0 END) AS primary_cnt,
                       SUM(CASE WHEN is_primary = 0 THEN 1 ELSE 0 END) AS cross_cnt
                FROM fr_company_chain
                GROUP BY chain_code
                """
            ).fetchall()
        }

        segs_by_chain = self._build_chain_segments(conn, chain_code=None, include_cross=False, year=year)

        chains: dict[str, dict[str, Any]] = {}
        for c in chain_rows:
            prim_cnt, cross_cnt = chain_counts.get(c["chain_code"], (0, 0))
            segs = segs_by_chain.get(c["chain_code"], [])
            chains[c["short_name"]] = {
                "code": c["chain_code"],
                "atlasGroupId": c["atlas_group_id"],
                "name": c["name"],
                "short": c["short_name"],
                "en": c["en_label"],
                "tagline": c["tagline"],
                "poolTotal": c["pool_total"],
                "listedEst": c["listed_target"],
                "listedCovered": prim_cnt,
                "crossAvailable": cross_cnt,
                "level1Count": len(segs),
                "level2Count": sum(len(s.get("children") or []) for s in segs),
                "colorVar": c["color_token"],
                "segments": segs,
            }

        result = {
            "version": "2.0",
            "source": "sqlite",
            "schemaVersion": self.schema_version(),
            "reportYear": year,
            "totalCompanies": total_companies,
            "generatedNote": f"{year - 2}—{year}完整年报数据（SQLite 实时驱动，产业链一二级骨架与主页同源）",
            "schema": _schema_dict(),
            "chains": chains,
            "plannedChains": [r["name"] for r in planned_rows] or PLANNED_CHAINS,
        }
        with self._cache_lock:
            if self._version == snap_ver:
                self._meta_cache[year] = (snap_ver, result)
        self._log_slow("read_chains_meta", (time.perf_counter() - t0) * 1000.0, SLOW_MS_POINT, len(chains))
        return result

    def _compute_agg_from_sql_rows(
        self, rows: list[sqlite3.Row], mode: str
    ) -> dict[str, dict[str, Any]]:
        """在 SQL 已按 chain/segment/cross 精准过滤后的最小列集上计算 9 项指标（均值/中位数/整体法合计）。"""

        def clean(vals: list[float | None]) -> list[float]:
            return [v for v in vals if v is not None and not math.isnan(v) and not math.isinf(v)]

        def mean_fn(vals: list[float]) -> float | None:
            return sum(vals) / len(vals) if vals else None

        def med_fn(vals: list[float]) -> float | None:
            if not vals:
                return None
            s = sorted(vals)
            m = len(s) // 2
            return s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2.0

        def sum_fn(vals: list[float]) -> float | None:
            return sum(vals) if vals else None

        if mode == "sum":
            rev25, rev24 = sum_fn(clean([r["rev25"] for r in rows])), sum_fn(clean([r["rev24"] for r in rows]))
            np25, np24 = sum_fn(clean([r["np25"] for r in rows])), sum_fn(clean([r["np24"] for r in rows]))
            gp25, gp24 = sum_fn(clean([r["gp25"] for r in rows])), sum_fn(clean([r["gp24"] for r in rows]))
            ta25, ta24 = sum_fn(clean([r["ta25"] for r in rows])), sum_fn(clean([r["ta24"] for r in rows]))
            tl25, tl24 = sum_fn(clean([r["tl25"] for r in rows])), sum_fn(clean([r["tl24"] for r in rows]))
            eq25 = sum_fn(clean([r["eq25"] for r in rows]))
            eq24 = sum_fn(clean([r["eq24"] for r in rows]))
            eq23 = sum_fn(clean([r["eq23"] for r in rows]))
            ocf25, ocf24 = sum_fn(clean([r["ocf25"] for r in rows])), sum_fn(clean([r["ocf24"] for r in rows]))

            avg_eq25 = ((eq24 + eq25) / 2.0) if (eq24 is not None and eq25 is not None) else None
            avg_eq24 = ((eq23 + eq24) / 2.0) if (eq23 is not None and eq24 is not None) else None
            pairs = {
                "rev": (rev25, rev24, False, len(clean([r["rev25"] for r in rows]))),
                "np": (np25, np24, False, len(clean([r["np25"] for r in rows]))),
                "nm": (safe_div(np25, rev25), safe_div(np24, rev24), True, len(clean([r["nm25"] for r in rows]))),
                "gm": (safe_div(gp25, rev25), safe_div(gp24, rev24), True, len(clean([r["gm25"] for r in rows]))),
                "ta": (ta25, ta24, False, len(clean([r["ta25"] for r in rows]))),
                "tl": (tl25, tl24, False, len(clean([r["tl25"] for r in rows]))),
                "dr": (safe_div(tl25, ta25), safe_div(tl24, ta24), True, len(clean([r["dr25"] for r in rows]))),
                "roe": (
                    safe_div(np25, avg_eq25, require_pos_den=True),
                    safe_div(np24, avg_eq24, require_pos_den=True),
                    True,
                    len(clean([r["roe25"] for r in rows])),
                ),
                "ocf": (ocf25, ocf24, False, len(clean([r["ocf25"] for r in rows]))),
            }
            return {
                key: {
                    "v25": rnd(v25),
                    "v24": rnd(v24),
                    "delta": rnd(diff_chg(v25, v24) if is_pct else rel_chg(v25, v24)),
                    "validSampleCount": cnt,
                }
                for key, (v25, v24, is_pct, cnt) in pairs.items()
            }

        agg_fn = med_fn if mode == "med" else mean_fn
        specs = [
            ("rev", "rev25", "rev24", False),
            ("np", "np25", "np24", False),
            ("nm", "nm25", "nm24", True),
            ("gm", "gm25", "gm24", True),
            ("ta", "ta25", "ta24", False),
            ("tl", "tl25", "tl24", False),
            ("dr", "dr25", "dr24", True),
            ("roe", "roe25", "roe24", True),
            ("ocf", "ocf25", "ocf24", False),
        ]
        out: dict[str, dict[str, Any]] = {}
        pool_size = len(rows)
        for key, f25, f24, is_pct in specs:
            v25_list = clean([r[f25] for r in rows])
            v24_list = clean([r[f24] for r in rows])
            if is_pct and mode == "avg" and pool_size > 5:
                b25 = [v for v in v25_list if -5.0 <= v <= 5.0]
                b24 = [v for v in v24_list if -5.0 <= v <= 5.0]
                v25_list = b25 or v25_list
                v24_list = b24 or v24_list
            v25, v24 = agg_fn(v25_list), agg_fn(v24_list)
            out[key] = {
                "v25": rnd(v25),
                "v24": rnd(v24),
                "delta": rnd(diff_chg(v25, v24) if is_pct else rel_chg(v25, v24)),
                "validSampleCount": len(v25_list),
            }
        return out

    @_pooled_read
    def read_overview(
        self,
        chain_key: str,
        *,
        agg: str = "avg",
        segment: str = "",
        sub_segment: str = "",
        include_cross: bool = False,
        year: int = 2025,
    ) -> dict[str, Any] | None:
        """纯 SQL 下推的产业链总览 9 项核心指标聚合（支持一级/二级环节筛选与实时覆盖计数）。"""
        t0 = time.perf_counter()
        code = normalize_chain_code(chain_key)
        conn = self._conn()
        chain_row = conn.execute(
            "SELECT chain_code, short_name, name, pool_total, listed_target FROM fr_chain WHERE chain_code = ? OR short_name = ?",
            (code, chain_key),
        ).fetchone()
        if not chain_row:
            return None
        code = chain_row["chain_code"]
        chain_short = chain_row["short_name"]

        cross_avail = int(
            conn.execute(
                "SELECT COUNT(*) FROM fr_company_chain WHERE chain_code = ? AND is_primary = 0",
                (code,),
            ).fetchone()[0]
        )

        primary_filter = "" if include_cross else "AND cc.is_primary = 1"
        chain_rows = conn.execute(
            f"""
            SELECT cc.company_id, cc.is_primary, cc.level1_segment, cc.level2_segment,
                   k25.revenue AS rev25, k24.revenue AS rev24,
                   k25.gross_profit AS gp25, k24.gross_profit AS gp24,
                   k25.net_profit AS np25, k24.net_profit AS np24,
                   k25.net_margin AS nm25, k24.net_margin AS nm24,
                   k25.gross_margin AS gm25, k24.gross_margin AS gm24,
                   k25.total_assets AS ta25, k24.total_assets AS ta24,
                   k25.total_liabilities AS tl25, k24.total_liabilities AS tl24,
                   k25.net_assets AS eq25, k24.net_assets AS eq24, k23.net_assets AS eq23,
                   k25.debt_ratio AS dr25, k24.debt_ratio AS dr24,
                   k25.roe_total AS roe25, k24.roe_total AS roe24,
                   k25.ocf AS ocf25, k24.ocf AS ocf24
            FROM fr_company_chain cc
            LEFT JOIN fr_company_period_kpi k25
              ON k25.company_id = cc.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
            LEFT JOIN fr_company_period_kpi k24
              ON k24.company_id = cc.company_id AND k24.period_code = ? AND k24.period_type = 'FY'
            LEFT JOIN fr_company_period_kpi k23
              ON k23.company_id = cc.company_id AND k23.period_code = ? AND k23.period_type = 'FY'
            WHERE cc.chain_code = ? {primary_filter}
            """,
            (str(year), str(year - 1), str(year - 2), code),
        ).fetchall()

        seg_clean = str(segment or "").strip()
        sub_seg_clean = str(sub_segment or "").strip()
        hero_rows = chain_rows
        if seg_clean:
            hero_rows = [r for r in hero_rows if r["level1_segment"] == seg_clean]
        if sub_seg_clean:
            hero_rows = [r for r in hero_rows if r["level2_segment"] == sub_seg_clean]

        mode = agg if agg in ("avg", "med", "sum") else "avg"
        metrics = self._compute_agg_from_sql_rows(hero_rows, mode)
        chain_avg = self._compute_agg_from_sql_rows(chain_rows, "avg")
        segments_live = self._build_chain_segments(
            conn, chain_code=code, include_cross=include_cross, year=year
        ).get(code, [])

        self._log_slow("read_overview", (time.perf_counter() - t0) * 1000.0, SLOW_MS_AGG, len(chain_rows))
        return {
            "chainId": code,
            "chainShort": chain_short,
            "reportYear": year,
            "aggMode": mode,
            "segment": seg_clean,
            "subSegment": sub_seg_clean,
            "includeCross": include_cross,
            "sampleCount": len(hero_rows),
            "totalChainCount": len(chain_rows),
            "crossChainAvailableCount": cross_avail,
            "metrics": metrics,
            "benchmarkAvg": {k: v["v25"] for k, v in chain_avg.items()},
            "segments": segments_live,
        }

    def query_companies_page(
        self,
        *,
        chain_key: str = "",
        segment: str = "",
        sub_segment: str = "",
        include_cross: bool = False,
        query: str = "",
        sort: str = "rev25_desc",
        page: int = 1,
        page_size: int = DEFAULT_PAGE_SIZE,
        cursor: str | None = None,
        ids: list[str] | None = None,
        year: int = 2025,
    ) -> dict[str, Any]:
        """企业列表分页查询入口：按参数 + 数据版本号缓存结果。

        多人同时打开同一条链的首页、或反复翻同一页时直接命中缓存，
        避免每次请求都跑 SQL 并回表组装（并发 SQLite 读在资源受限机器上开销明显）。
        """
        version = self._version
        cache_key = None
        if ids is None:
            cache_key = (
                year,
                normalize_chain_code(chain_key) if chain_key else "",
                str(segment or "").strip(),
                str(sub_segment or "").strip(),
                bool(include_cross),
                str(query or "").strip(),
                str(sort or ""),
                int(page),
                int(page_size),
                str(cursor or ""),
            )
            with self._cache_lock:
                cached = self._page_cache.get(cache_key)
                if cached is not None and cached[0] == version:
                    self._page_cache.move_to_end(cache_key)
                    return cached[1]
        result = self._query_companies_page_uncached(
            chain_key=chain_key,
            segment=segment,
            sub_segment=sub_segment,
            include_cross=include_cross,
            query=query,
            sort=sort,
            page=page,
            page_size=page_size,
            cursor=cursor,
            ids=ids,
            year=year,
        )
        if cache_key is not None:
            with self._cache_lock:
                if self._version == version:
                    self._page_cache[cache_key] = (version, result)
                    self._page_cache.move_to_end(cache_key)
                    while len(self._page_cache) > PAGE_CACHE_MAX_ENTRIES:
                        self._page_cache.popitem(last=False)
        return result

    @_pooled_read
    def _query_companies_page_uncached(
        self,
        *,
        chain_key: str = "",
        segment: str = "",
        sub_segment: str = "",
        include_cross: bool = False,
        query: str = "",
        sort: str = "rev25_desc",
        page: int = 1,
        page_size: int = DEFAULT_PAGE_SIZE,
        cursor: str | None = None,
        ids: list[str] | None = None,
        year: int = 2025,
    ) -> dict[str, Any]:
        """服务端真分页查询：支持延迟关联 Offset 分页、Keyset 游标分页、一级/二级环节筛选、FTS5 检索及批量对比。"""
        t0 = time.perf_counter()
        conn = self._conn()

        # 1. 同业对比批量 ID 查询模式（单次 IN 查询，杜绝 N+1）
        if ids is not None:
            clean_ids = [str(x).strip() for x in ids if str(x).strip()]
            if len(clean_ids) > MAX_COMPARE_IDS:
                raise ValueError(f"批量对比企业数不能超过 {MAX_COMPARE_IDS} 户")
            if not clean_ids:
                return {"items": [], "total": 0, "page": 1, "pageSize": len(clean_ids), "totalPages": 1, "hasMore": False}
            keys = [_internal_id(key) or security_code(key) for key in clean_ids]
            placeholders = ",".join("?" for _ in keys)
            found = conn.execute(
                f"SELECT company_id, stock_code FROM fr_company WHERE stock_code IN ({placeholders})"
                f" OR company_id IN ({placeholders})",
                [k if isinstance(k, str) and k else None for k in keys]
                + [k if isinstance(k, int) else None for k in keys],
            ).fetchall()
            cid_by_key = {k: r["company_id"] for r in found for k in (r["stock_code"], r["company_id"]) if k}
            ordered_cids = list(dict.fromkeys(cid_by_key[k] for k in keys if k in cid_by_key))
            items = self._hydrate_company_cards(conn, ordered_cids, year=year)
            self._log_slow("query_companies_by_ids", (time.perf_counter() - t0) * 1000.0, SLOW_MS_POINT, len(items))
            return {
                "items": items,
                "total": len(items),
                "page": 1,
                "pageSize": len(items),
                "totalPages": 1,
                "hasMore": False,
                "reportYear": year,
            }

        # 2. 参数严格校验（分页上限与排序白名单）
        if sort not in SORT_WHITELIST:
            raise ValueError(f"不支持的排序字段：{sort}（允许：{', '.join(SORT_WHITELIST)}）")
        if page < 1:
            raise ValueError("page 必须 >= 1")
        if page_size < 1 or page_size > MAX_PAGE_SIZE:
            raise ValueError(f"pageSize 必须在 1 到 {MAX_PAGE_SIZE} 之间")

        sort_col, sort_dir = SORT_WHITELIST[sort]
        where_clauses: list[str] = []
        params: list[Any] = [str(year)]
        join_sql = """
            FROM fr_company c
            JOIN fr_company_chain cc ON cc.company_id = c.company_id
            LEFT JOIN fr_company_period_kpi k25
              ON k25.company_id = c.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
        """

        ctx_chain_code: str | None = None
        if chain_key:
            code = normalize_chain_code(chain_key)
            ctx_chain_code = code
            where_clauses.append("cc.chain_code = ?")
            params.append(code)
            if not include_cross:
                where_clauses.append("cc.is_primary = 1")
        else:
            where_clauses.append("cc.is_primary = 1")

        seg_clean = str(segment or "").strip()
        if seg_clean:
            where_clauses.append("cc.level1_segment = ?")
            params.append(seg_clean)

        sub_seg_clean = str(sub_segment or "").strip()
        if sub_seg_clean:
            where_clauses.append("cc.level2_segment = ?")
            params.append(sub_seg_clean)

        q_clean = str(query or "").strip()
        stock = security_code(q_clean)
        if stock:
            where_clauses.append("c.stock_code = ?")
            params.append(stock)
        elif q_clean:
            fts_expr = build_fts_query(q_clean)
            if not fts_expr:
                return {
                    "items": [],
                    "page": page,
                    "pageSize": page_size,
                    "total": 0,
                    "totalPages": 1,
                    "hasMore": False,
                    "nextCursor": None,
                    "sort": sort,
                    "reportYear": year,
                }
            join_sql += " JOIN fr_company_fts fts ON fts.company_id = c.company_id "
            where_clauses.append("fts.search_text MATCH ?")
            params.append(fts_expr)

        # 确定性全序：NULL 始终置后，并列值按 company_id ASC 打破平局
        order_sql = f"ORDER BY ({sort_col} IS NULL) ASC, {sort_col} {sort_dir}, c.company_id ASC"
        base_where = "WHERE " + " AND ".join(where_clauses)

        # 3A. Keyset / 游标分页（深分页 O(log N)，免 COUNT）
        if cursor:
            cur_val, cur_id = decode_cursor(cursor, sort)
            cursor_where = list(where_clauses)
            cursor_params = list(params)
            if cur_val is None:
                cursor_where.append(f"({sort_col} IS NULL AND c.company_id > ?)")
                cursor_params.append(cur_id)
            elif sort_dir == "DESC":
                cursor_where.append(
                    f"(({sort_col} IS NOT NULL AND ({sort_col} < ? OR ({sort_col} = ? AND c.company_id > ?))) OR {sort_col} IS NULL)"
                )
                cursor_params.extend([cur_val, cur_val, cur_id])
            else:
                cursor_where.append(
                    f"(({sort_col} IS NOT NULL AND ({sort_col} > ? OR ({sort_col} = ? AND c.company_id > ?))) OR {sort_col} IS NULL)"
                )
                cursor_params.extend([cur_val, cur_val, cur_id])

            id_rows = conn.execute(
                f"SELECT c.company_id, {sort_col} AS sort_val {join_sql} WHERE {' AND '.join(cursor_where)} {order_sql} LIMIT ?",
                [*cursor_params, page_size + 1],
            ).fetchall()
            has_more = len(id_rows) > page_size
            page_rows = id_rows[:page_size]
            next_cursor = (
                encode_cursor(sort, page_rows[-1]["sort_val"], page_rows[-1]["company_id"])
                if (has_more and page_rows)
                else None
            )
            items = self._hydrate_company_cards(
                conn, [r["company_id"] for r in page_rows], year=year, context_chain_code=ctx_chain_code
            )
            self._log_slow("query_companies_cursor", (time.perf_counter() - t0) * 1000.0, SLOW_MS_LIST, len(items))
            return {
                "items": items,
                "pageSize": page_size,
                "hasMore": has_more,
                "nextCursor": next_cursor,
                "sort": sort,
                "reportYear": year,
            }

        # 3B. Offset 分页（延迟关联：先仅查主键 ID 再批量回表）
        total = int(conn.execute(f"SELECT COUNT(*) {join_sql} {base_where}", params).fetchone()[0])
        total_pages = max(1, (total + page_size - 1) // page_size)
        safe_page = min(page, total_pages)
        offset = (safe_page - 1) * page_size

        id_rows = conn.execute(
            f"SELECT c.company_id, {sort_col} AS sort_val {join_sql} {base_where} {order_sql} LIMIT ? OFFSET ?",
            [*params, page_size, offset],
        ).fetchall()
        has_more = safe_page < total_pages
        next_cursor = (
            encode_cursor(sort, id_rows[-1]["sort_val"], id_rows[-1]["company_id"])
            if (has_more and id_rows)
            else None
        )
        items = self._hydrate_company_cards(
            conn, [r["company_id"] for r in id_rows], year=year, context_chain_code=ctx_chain_code
        )
        self._log_slow("query_companies_page", (time.perf_counter() - t0) * 1000.0, SLOW_MS_LIST, len(items))
        return {
            "items": items,
            "page": safe_page,
            "pageSize": page_size,
            "total": total,
            "totalPages": total_pages,
            "hasMore": has_more,
            "nextCursor": next_cursor,
            "sort": sort,
            "reportYear": year,
        }

    @_pooled_read
    def search_companies(
        self,
        *,
        query: str = "",
        chain_key: str = "",
        limit: int = DEFAULT_SEARCH_LIMIT,
        year: int = 2025,
    ) -> dict[str, Any]:
        """⌘K 与侧边快切栏专用 FTS5 检索接口（严格 LIMIT <= 50，零全表 LIKE 扫描）。"""
        t0 = time.perf_counter()
        if limit < 1 or limit > MAX_SEARCH_LIMIT:
            raise ValueError(f"limit 必须在 1 到 {MAX_SEARCH_LIMIT} 之间")

        conn = self._conn()
        q_clean = str(query or "").strip()
        where_clauses = ["cc.is_primary = 1"]
        params: list[Any] = [str(year)]
        join_sql = """
            FROM fr_company c
            JOIN fr_company_chain cc ON cc.company_id = c.company_id
            LEFT JOIN fr_company_period_kpi k25
              ON k25.company_id = c.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
        """

        if chain_key:
            where_clauses.append("cc.chain_code = ?")
            params.append(normalize_chain_code(chain_key))

        stock = security_code(q_clean)
        if stock:
            where_clauses.append("c.stock_code = ?")
            params.append(stock)
        elif q_clean:
            fts_expr = build_fts_query(q_clean)
            if not fts_expr:
                return {"items": [], "total": 0, "limit": limit, "query": q_clean}
            join_sql += " JOIN fr_company_fts fts ON fts.company_id = c.company_id "
            where_clauses.append("fts.search_text MATCH ?")
            params.append(fts_expr)

        where_sql = "WHERE " + " AND ".join(where_clauses)
        total = int(conn.execute(f"SELECT COUNT(*) {join_sql} {where_sql}", params).fetchone()[0])
        id_rows = conn.execute(
            f"""
            SELECT c.company_id
            {join_sql}
            {where_sql}
            ORDER BY (k25.revenue IS NULL) ASC, k25.revenue DESC, c.company_id ASC
            LIMIT ?
            """,
            [*params, limit],
        ).fetchall()
        items = self._hydrate_company_cards(conn, [r["company_id"] for r in id_rows], year=year)
        self._log_slow("search_companies", (time.perf_counter() - t0) * 1000.0, SLOW_MS_LIST, len(items))
        return {"items": items, "total": total, "limit": limit, "query": q_clean}

    def read_catalog(self, year: int = 2025, *, chain_code: str | None = None) -> dict[str, Any]:
        """兼容接口：返回目录（可选按 chain_code 严格过滤归属企业，带写版本号缓存）。

        缓存未命中时单飞：冷缓存下的并发请求只让一个线程组装目录，其余等待复用。
        """
        norm_chain = normalize_chain_code(chain_code) if chain_code else ""
        cache_key = (year, norm_chain)
        cached = self._cached_catalog(cache_key)
        if cached is not None:
            return cached
        with self._catalog_build_lock:
            cached = self._cached_catalog(cache_key)
            if cached is not None:
                return cached
            return self._build_catalog(year, norm_chain, cache_key)

    def _cached_catalog(self, cache_key: tuple[int, str]) -> dict[str, Any] | None:
        with self._cache_lock:
            cached = self._catalog_cache.get(cache_key)
            if cached and cached[0] == self._version:
                return cached[1]
        return None

    @_pooled_read
    def _build_catalog(self, year: int, norm_chain: str, cache_key: tuple[int, str]) -> dict[str, Any]:
        with self._cache_lock:
            snap_ver = self._version

        t0 = time.perf_counter()
        meta = self.read_chains_meta(year=year)
        conn = self._conn()
        if norm_chain:
            id_rows = conn.execute(
                """
                SELECT c.company_id
                FROM fr_company c
                JOIN fr_company_chain cc ON cc.company_id = c.company_id AND cc.chain_code = ?
                LEFT JOIN fr_company_period_kpi k25
                  ON k25.company_id = c.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
                ORDER BY (k25.revenue IS NULL) ASC, k25.revenue DESC, c.company_id ASC
                """,
                (norm_chain, str(year)),
            ).fetchall()
            companies = self._hydrate_company_cards(
                conn, [r["company_id"] for r in id_rows], year=year, context_chain_code=norm_chain
            )
        else:
            id_rows = conn.execute(
                """
                SELECT c.company_id
                FROM fr_company c
                JOIN fr_company_chain cc ON cc.company_id = c.company_id AND cc.is_primary = 1
                LEFT JOIN fr_company_period_kpi k25
                  ON k25.company_id = c.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
                ORDER BY (k25.revenue IS NULL) ASC, k25.revenue DESC, c.company_id ASC
                """,
                (str(year),),
            ).fetchall()
            companies = self._hydrate_company_cards(conn, [r["company_id"] for r in id_rows], year=year)
        result = {**meta, "companies": companies}
        with self._cache_lock:
            if self._version == snap_ver:
                self._catalog_cache[cache_key] = (snap_ver, result)
        self._log_slow("read_catalog", (time.perf_counter() - t0) * 1000.0, SLOW_MS_AGG, len(companies))
        return result

    def _compute_dupont_and_pa_from_rows(
        self,
        bs_by_year: dict[int, sqlite3.Row],
        is_by_year: dict[int, sqlite3.Row],
        cf_by_year: dict[int, sqlite3.Row],
        years: list[int],
    ) -> tuple[list[list[float | None]], list[list[list[float | None]]]]:
        def bs_v(yr: int, col: str) -> float | None:
            row = bs_by_year.get(yr)
            return row[col] if row is not None else None

        def is_v(yr: int, col: str) -> float | None:
            row = is_by_year.get(yr)
            return row[col] if row is not None else None

        def cf_v(yr: int, col: str) -> float | None:
            row = cf_by_year.get(yr)
            return row[col] if row is not None else None

        def avg_bs(yr: int, col: str) -> float | None:
            cur, prv = bs_v(yr, col), bs_v(yr - 1, col)
            return (cur + prv) / 2.0 if (cur is not None and prv is not None) else None

        def parent_eq(yr: int) -> float | None:
            v = bs_v(yr, "parent_equity")
            return v if v is not None else bs_v(yr, "net_assets")

        def avg_parent_eq(yr: int) -> float | None:
            cur, prv = parent_eq(yr), parent_eq(yr - 1)
            return (cur + prv) / 2.0 if (cur is not None and prv is not None) else None

        per_y: dict[int, dict[str, float | None]] = {}
        for yr in years:
            rev = is_v(yr, "revenue")
            cost = is_v(yr, "cost_of_revenue")
            gp = is_v(yr, "gross_profit")
            if gp is None and rev is not None and cost is not None:
                gp = rev - cost
            taxes = is_v(yr, "taxes_and_surcharges")
            sell = is_v(yr, "selling_expenses")
            admin = is_v(yr, "admin_expenses")
            rd = is_v(yr, "rd_expenses")
            fin = is_v(yr, "finance_expenses")
            int_exp = is_v(yr, "interest_expense")
            period_exp = is_v(yr, "period_expenses")
            if period_exp is None:
                parts = [x for x in (sell, admin, rd, fin) if x is not None]
                period_exp = sum(parts) if parts else None
            pretax = is_v(yr, "total_profit")
            tax = is_v(yr, "income_tax_expense")
            np_tot = is_v(yr, "net_profit")
            np_par = is_v(yr, "parent_net_profit")
            ebit = (pretax + fin) if (pretax is not None and fin is not None) else pretax

            ta = bs_v(yr, "total_assets")
            eq = bs_v(yr, "net_assets")
            tl = (ta - eq) if (ta is not None and eq is not None) else None
            dr = bs_v(yr, "debt_ratio")
            if dr is None:
                dr = safe_div(tl, ta, require_pos_den=True)

            ca = bs_v(yr, "current_assets_total")
            cl = bs_v(yr, "current_liabilities_total")
            stb = bs_v(yr, "short_term_borrowings")
            ltb = bs_v(yr, "long_term_borrowings")
            cp_ncl = bs_v(yr, "current_portion_noncurrent_liab")
            bonds = bs_v(yr, "bonds_payable")

            avg_ta = avg_bs(yr, "total_assets")
            avg_eq = avg_bs(yr, "net_assets")
            avg_peq = avg_parent_eq(yr)
            avg_ca = avg_bs(yr, "current_assets_total")
            avg_ar = avg_bs(yr, "accounts_receivable")
            avg_inv = avg_bs(yr, "inventory")
            avg_fa = avg_bs(yr, "fixed_assets")

            ocf = cf_v(yr, "operating_net_cashflow")
            depr = cf_v(yr, "depreciation")
            amort = cf_v(yr, "amortization")

            debt_items = [x for x in (stb, cp_ncl, ltb, bonds) if x is not None]
            debt_r = safe_div(sum(debt_items), tl, require_pos_den=True) if debt_items else None

            ic_denom = None
            if eq is not None and (ltb is not None or stb is not None):
                ic_denom = eq + (ltb or 0.0) + (stb or 0.0)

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
                "debt_r": debt_r,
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
            return make_five_tuple(per_y[years[0]][key], per_y[years[1]][key], per_y[years[2]][key], is_pct_diff=is_pct)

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
            [series("nm_tot", True), series("ebit_m", True), series("gm", True), series("etr", True), series("tax_r", True)],
            [series("fin_r", True), series("sell_r", True), series("admin_r", True), series("rd_r", True), series("exp_r", True)],
            [series("em_tot", False), series("dr", True), series("cr", False), series("debt_r", True), series("int_burden", True), series("int_cov", False)],
            [series("ato", False), series("cato", False), series("arto", False), series("invto", False), series("fato", False)],
            [series("cash_np", False), series("cash_rev", True), series("cash_ta", True), series("cash_ic", True), series("cash_eq", True), series("cash_cap", False)],
        ]
        return dp, pa

    def _build_rev_items(self, rows: list[sqlite3.Row], years: list[int]) -> tuple[list[dict[str, Any]], list[str]]:
        by_line: dict[tuple[str, int], dict[int, sqlite3.Row]] = {}
        order: dict[tuple[str, int], int] = {}
        unfilled_set: set[tuple[str, int]] = set()

        for r in rows:
            key = (r["product_name"], r["product_seq"] or 1)
            order[key] = min(order.get(key, r["display_order"]), r["display_order"])
            if r["is_unfilled"]:
                unfilled_set.add(key)
            if r["period_type"] == "FY" and r["fiscal_year"] in years:
                by_line.setdefault(key, {})[r["fiscal_year"]] = r

        filled: list[dict[str, Any]] = []
        unfilled: list[str] = []

        for key in sorted(order, key=lambda k: (order[k], k)):
            name, seq = key
            ymap = by_line.get(key, {})
            has_num = any(
                (ymap.get(y) is not None)
                and any(ymap[y][col] is not None for col in ("revenue", "cost", "gross_profit"))
                for y in years
            )
            if not has_num:
                if key in unfilled_set or not ymap:
                    unfilled.append(name if seq == 1 else f"{name}（{seq}）")
                continue

            def col_vals(col: str) -> tuple[float | None, float | None, float | None]:
                return tuple(ymap[y][col] if y in ymap else None for y in years)  # type: ignore[return-value]

            r_vals = col_vals("revenue")
            rs_vals = col_vals("revenue_share")
            c_vals = col_vals("cost")
            g_vals = list(col_vals("gross_profit"))
            gm_vals = list(col_vals("gross_margin"))
            gs_vals = col_vals("gross_profit_share")
            for i in range(3):
                if g_vals[i] is None and r_vals[i] is not None and c_vals[i] is not None:
                    g_vals[i] = r_vals[i] - c_vals[i]
                if gm_vals[i] is None and g_vals[i] is not None and r_vals[i]:
                    gm_vals[i] = safe_div(g_vals[i], r_vals[i])

            filled.append(
                {
                    "l": name,
                    "productSeq": seq,
                    "r": make_five_tuple(r_vals[0], r_vals[1], r_vals[2], is_pct_diff=False),
                    "rs": make_five_tuple(rs_vals[0], rs_vals[1], rs_vals[2], is_pct_diff=True),
                    "c": make_five_tuple(c_vals[0], c_vals[1], c_vals[2], is_pct_diff=False),
                    "g": make_five_tuple(g_vals[0], g_vals[1], g_vals[2], is_pct_diff=False),
                    "gm": make_five_tuple(gm_vals[0], gm_vals[1], gm_vals[2], is_pct_diff=True),
                    "gs": make_five_tuple(gs_vals[0], gs_vals[1], gs_vals[2], is_pct_diff=True),
                }
            )
        return filled, unfilled

    def _find_peer_neighbors(
        self, conn: sqlite3.Connection, company_id: int, chain_code: str, year: int
    ) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """按同链 25 营收降序查上一户 / 下一户，支持单户页零全量加载翻页。"""
        peers = conn.execute(
            """
            SELECT c.company_id, c.stock_code, c.short_name
            FROM fr_company_chain cc
            JOIN fr_company c ON c.company_id = cc.company_id
            LEFT JOIN fr_company_period_kpi k25
              ON k25.company_id = c.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
            WHERE cc.chain_code = ? AND cc.is_primary = 1
            ORDER BY (k25.revenue IS NULL) ASC, k25.revenue DESC, c.company_id ASC
            """,
            (str(year), chain_code),
        ).fetchall()
        if len(peers) <= 1:
            return None, None
        idx = next((i for i, r in enumerate(peers) if r["company_id"] == company_id), -1)
        if idx < 0:
            return None, None
        prev_r = peers[(idx - 1) % len(peers)]
        next_r = peers[(idx + 1) % len(peers)]
        return (
            {"id": _report_id(prev_r), "name": prev_r["short_name"]},
            {"id": _report_id(next_r), "name": next_r["short_name"]},
        )

    @_pooled_read
    def read_company_detail(self, identifier: str | int, year: int = 2025) -> dict[str, Any] | None:
        """单户深度财报查询（全显式列，零 SELECT *，含完整现金流、2026H1、勾稽摘要与同链上下户）。"""
        t0 = time.perf_counter()
        cid = self.resolve_company_id(identifier)
        if cid is None:
            return None
        years = [year - 2, year - 1, year]
        conn = self._conn()

        comp = conn.execute(
            """
            SELECT company_id, credit_code, stock_code, short_name, full_name, board, region
            FROM fr_company
            WHERE company_id = ?
            """,
            (cid,),
        ).fetchone()
        if not comp:
            return None

        cc_rows = conn.execute(
            """
            SELECT cc.chain_code, c.short_name AS chain_short, cc.is_primary,
                   cc.level1_segment, cc.level2_segment, cc.level3_segment, cc.tier, cc.cross_label
            FROM fr_company_chain cc
            JOIN fr_chain c ON c.chain_code = cc.chain_code
            WHERE cc.company_id = ?
            """,
            (cid,),
        ).fetchall()

        prim = next((r for r in cc_rows if r["is_primary"] == 1), cc_rows[0] if cc_rows else None)
        cross = []
        for r in cc_rows:
            if r["is_primary"] == 0:
                lbl = r["cross_label"] or (
                    f"{r['chain_short']} · {r['level1_segment']}" if r["level1_segment"] else r["chain_short"]
                )
                if lbl not in cross:
                    cross.append(lbl)

        notes = {
            r["sheet_type"]: r["note_text"]
            for r in conn.execute(
                "SELECT sheet_type, note_text FROM fr_statement_note WHERE company_id = ?", (cid,)
            ).fetchall()
        }

        bs_cols_sql = ", ".join(BS_ALL_COLS)
        is_cols_sql = ", ".join(IS_ALL_COLS)
        cf_cols_sql = ", ".join(CF_ALL_COLS)

        bs_rows = conn.execute(
            f"SELECT period_code, fiscal_year, period_type, scope, {bs_cols_sql} "
            f"FROM fr_balance_sheet WHERE company_id = ? ORDER BY fiscal_year ASC, period_type ASC",
            (cid,),
        ).fetchall()
        is_rows = conn.execute(
            f"SELECT period_code, fiscal_year, period_type, scope, {is_cols_sql} "
            f"FROM fr_income_statement WHERE company_id = ? ORDER BY fiscal_year ASC, period_type ASC",
            (cid,),
        ).fetchall()
        cf_rows = conn.execute(
            f"SELECT period_code, fiscal_year, period_type, scope, {cf_cols_sql} "
            f"FROM fr_cash_flow WHERE company_id = ? ORDER BY fiscal_year ASC, period_type ASC",
            (cid,),
        ).fetchall()
        rev_rows = conn.execute(
            """
            SELECT period_code, fiscal_year, period_type, dim_type, product_name, product_seq,
                   revenue, revenue_share, cost, gross_profit, gross_margin, gross_profit_share,
                   display_order, is_unfilled, caliber_flag
            FROM fr_revenue_composition
            WHERE company_id = ?
            ORDER BY display_order ASC, fiscal_year ASC, product_seq ASC
            """,
            (cid,),
        ).fetchall()
        kpi_rows = conn.execute(
            """
            SELECT fiscal_year, revenue, gross_profit, net_profit, parent_net_profit,
                   core_operating_profit, total_assets, net_assets, total_liabilities, ocf,
                   net_margin, gross_margin, debt_ratio, roe_total, roe_parent,
                   rd_rate, asset_turnover, cash_coverage
            FROM fr_company_period_kpi
            WHERE company_id = ? AND period_type = 'FY' AND fiscal_year BETWEEN ? AND ?
            """,
            (cid, year - 2, year),
        ).fetchall()
        check_summary_rows = conn.execute(
            "SELECT status, COUNT(*) AS cnt FROM fr_reconciliation_check WHERE company_id = ? GROUP BY status",
            (cid,),
        ).fetchall()
        product_diffs = conn.execute(
            """SELECT period_code, check_code, diff_val FROM fr_reconciliation_check
               WHERE company_id = ? AND scope = 'consolidated' AND status = 'diff'
                 AND check_group IN ('is_vs_rev', 'rev')
               ORDER BY period_code DESC, id""",
            (cid,),
        ).fetchall()

        prev_comp, next_comp = (
            self._find_peer_neighbors(conn, cid, prim["chain_code"], year) if prim else (None, None)
        )

        bs_fy: dict[str, dict[int, sqlite3.Row]] = {"parent": {}, "consolidated": {}}
        is_fy: dict[str, dict[int, sqlite3.Row]] = {"parent": {}, "consolidated": {}}
        cf_fy: dict[str, dict[int, sqlite3.Row]] = {"parent": {}, "consolidated": {}}
        periods_set: set[str] = set()
        h1_candidates: list[str] = []

        for r in bs_rows:
            if r["period_code"] != "2022":
                periods_set.add(r["period_code"])
            if r["period_type"] == "FY":
                bs_fy[r["scope"]][r["fiscal_year"]] = r
            elif r["period_type"] == "H1":
                h1_candidates.append(r["period_code"])
        for r in is_rows:
            periods_set.add(r["period_code"])
            if r["period_type"] == "FY":
                is_fy[r["scope"]][r["fiscal_year"]] = r
            elif r["period_type"] == "H1":
                h1_candidates.append(r["period_code"])
        for r in cf_rows:
            periods_set.add(r["period_code"])
            if r["period_type"] == "FY":
                cf_fy[r["scope"]][r["fiscal_year"]] = r
            elif r["period_type"] == "H1":
                h1_candidates.append(r["period_code"])

        def extract_matrix(spec_cols: list[tuple[str, bool]], by_year: dict[int, sqlite3.Row]) -> list[list[float | None]]:
            return [
                make_five_tuple(
                    by_year[years[0]][col] if years[0] in by_year else None,
                    by_year[years[1]][col] if years[1] in by_year else None,
                    by_year[years[2]][col] if years[2] in by_year else None,
                    is_pct_diff=is_pct,
                )
                for col, is_pct in spec_cols
            ]

        bs_spec_cols = [(col, col == "debt_ratio") for _, col in BS_DISPLAY_SPEC]
        is_spec_cols = [(col, False) for _, _, col in IS_DISPLAY_SPEC]
        cf_spec_cols = [(col, False) for _, col in CF_DISPLAY_SPEC]

        bs_p = extract_matrix(bs_spec_cols, bs_fy["parent"])
        bs_c = extract_matrix(bs_spec_cols, bs_fy["consolidated"])
        is_p = extract_matrix(is_spec_cols, is_fy["parent"])
        is_c = extract_matrix(is_spec_cols, is_fy["consolidated"])
        cf_p = extract_matrix(cf_spec_cols, cf_fy["parent"])
        cf_c = extract_matrix(cf_spec_cols, cf_fy["consolidated"])
        ocf_c = cf_c[0] if cf_c else [None] * 5

        prod_rows = [r for r in rev_rows if r["dim_type"] == "product"]
        reg_rows = [r for r in rev_rows if r["dim_type"] == "region"]
        rev_prod, unfilled_prod = self._build_rev_items(prod_rows, years)
        rev_reg, _ = self._build_rev_items(reg_rows, years)

        dp, pa = self._compute_dupont_and_pa_from_rows(
            bs_fy["consolidated"], is_fy["consolidated"], cf_fy["consolidated"], years
        )
        kpi_by_year = {r["fiscal_year"]: r for r in kpi_rows}
        kpi = self._row_to_kpi_summary(kpi_by_year.get(year - 2), kpi_by_year.get(year - 1), kpi_by_year.get(year))

        half_year: dict[str, Any] | None = None
        if h1_candidates:
            latest_h1 = sorted(set(h1_candidates))[-1]
            bs_h1 = {r["scope"]: r for r in bs_rows if r["period_code"] == latest_h1}
            is_h1 = {r["scope"]: r for r in is_rows if r["period_code"] == latest_h1}
            cf_h1 = {r["scope"]: r for r in cf_rows if r["period_code"] == latest_h1}
            rev_h1 = [
                {
                    "productName": r["product_name"],
                    "productSeq": r["product_seq"] or 1,
                    "revenue": rnd(r["revenue"]),
                    "revenueShare": rnd(r["revenue_share"]),
                    "cost": rnd(r["cost"]),
                    "grossProfit": rnd(r["gross_profit"]),
                    "grossMargin": rnd(r["gross_margin"]),
                    "grossProfitShare": rnd(r["gross_profit_share"]),
                }
                for r in prod_rows
                if r["period_code"] == latest_h1 and not r["is_unfilled"]
            ]
            half_year = {
                "periodCode": latest_h1,
                "bsP": [rnd(bs_h1["parent"][col]) if "parent" in bs_h1 else None for _, col in BS_DISPLAY_SPEC],
                "bsC": [rnd(bs_h1["consolidated"][col]) if "consolidated" in bs_h1 else None for _, col in BS_DISPLAY_SPEC],
                "isP": [rnd(is_h1["parent"][col]) if "parent" in is_h1 else None for _, _, col in IS_DISPLAY_SPEC],
                "isC": [rnd(is_h1["consolidated"][col]) if "consolidated" in is_h1 else None for _, _, col in IS_DISPLAY_SPEC],
                "cfP": [rnd(cf_h1["parent"][col]) if "parent" in cf_h1 else None for _, col in CF_DISPLAY_SPEC],
                "cfC": [rnd(cf_h1["consolidated"][col]) if "consolidated" in cf_h1 else None for _, col in CF_DISPLAY_SPEC],
                "revProd": rev_h1,
            }

        check_counts = {r["status"]: r["cnt"] for r in check_summary_rows}
        sub_parts = [x for x in (prim["level2_segment"], prim["level3_segment"]) if x] if prim else []
        sub_seg = " · ".join(sub_parts) if sub_parts else (prim["level1_segment"] if prim else "")

        self._log_slow("read_company_detail", (time.perf_counter() - t0) * 1000.0, SLOW_MS_POINT, 1)
        return {
            "id": _report_id(comp),
            "stockCode": comp["stock_code"] or "",
            "companyId": cid,
            "creditCode": comp["credit_code"] or "",
            "name": comp["short_name"],
            "full": comp["full_name"],
            "chain": prim["chain_short"] if prim else "",
            "seg": prim["level1_segment"] if prim else "",
            "subSeg": sub_seg,
            "tier": (prim["tier"] if prim else "") or "上市企业",
            "region": comp["region"] or "中国",
            "board": _report_board(comp),
            "cross": sorted(cross),
            "prevCompany": prev_comp,
            "nextCompany": next_comp,
            "bsNote": notes.get("bs") or DEFAULT_BS_NOTE,
            "isNote": notes.get("is") or DEFAULT_IS_NOTE,
            "cfNote": notes.get("cf") or DEFAULT_CF_NOTE,
            "revNote": notes.get("rev") or DEFAULT_REV_NOTE,
            "paNote": notes.get("pa") or DEFAULT_PA_NOTE,
            "bsP": bs_p,
            "bsC": bs_c,
            "isP": is_p,
            "isC": is_c,
            "ocfC": ocf_c,
            "cfP": cf_p,
            "cfC": cf_c,
            "revProd": rev_prod,
            "revReg": rev_reg,
            "unfilledProd": unfilled_prod,
            "dp": dp,
            "pa": pa,
            "kpi": kpi,
            "periods": sorted(periods_set),
            "halfYear": half_year,
            "reconciliation": {
                "summary": check_counts,
                "total": sum(check_counts.values()),
                "productDiffs": [
                    {"period": r["period_code"], "code": r["check_code"], "diff": r["diff_val"]}
                    for r in product_diffs
                ],
            },
        }

    @_pooled_read
    def read_reconciliation(
        self,
        identifier: str | int,
        *,
        period_code: str | None = None,
        status: str | None = None,
        scope: str | None = None,
        page: int = 1,
        page_size: int = 50,
    ) -> dict[str, Any] | None:
        """服务端分页读取单户 Sheet 5 勾稽校验明细（支持按期/状态/主体过滤，pageSize <= 100）。"""
        t0 = time.perf_counter()
        if page < 1:
            raise ValueError("page 必须 >= 1")
        if page_size < 1 or page_size > MAX_PAGE_SIZE:
            raise ValueError(f"pageSize 必须在 1 到 {MAX_PAGE_SIZE} 之间")
        if status and status not in CHECK_STATUS_WHITELIST:
            raise ValueError(f"非法勾稽状态：{status}")
        if scope and scope not in SCOPE_WHITELIST:
            raise ValueError(f"非法主体口径：{scope}")

        cid = self.resolve_company_id(identifier)
        if cid is None:
            return None
        conn = self._conn()
        comp = conn.execute(
            "SELECT company_id, stock_code, short_name, full_name FROM fr_company WHERE company_id = ?",
            (cid,),
        ).fetchone()

        where_clauses = ["company_id = ?"]
        params: list[Any] = [cid]
        if period_code:
            where_clauses.append("period_code = ?")
            params.append(period_code)
        if status:
            where_clauses.append("status = ?")
            params.append(status)
        if scope:
            where_clauses.append("scope = ?")
            params.append(scope)

        where_sql = "WHERE " + " AND ".join(where_clauses)
        summary_rows = conn.execute(
            f"SELECT status, COUNT(*) AS cnt FROM fr_reconciliation_check {where_sql} GROUP BY status",
            params,
        ).fetchall()
        summary = {r["status"]: r["cnt"] for r in summary_rows}
        total = sum(summary.values())
        total_pages = max(1, (total + page_size - 1) // page_size)
        safe_page = min(page, total_pages)
        offset = (safe_page - 1) * page_size

        rows = conn.execute(
            f"""
            SELECT period_code, scope, check_code, check_group, rule_desc,
                   lhs_val, rhs_val, diff_val, status, checked_at
            FROM fr_reconciliation_check
            {where_sql}
            ORDER BY period_code ASC, scope ASC, id ASC
            LIMIT ? OFFSET ?
            """,
            [*params, page_size, offset],
        ).fetchall()
        self._log_slow("read_reconciliation", (time.perf_counter() - t0) * 1000.0, SLOW_MS_LIST, len(rows))
        return {
            "id": _report_id(comp),
            "stockCode": comp["stock_code"] or "",
            "name": comp["short_name"],
            "full": comp["full_name"],
            "summary": summary,
            "page": safe_page,
            "pageSize": page_size,
            "total": total,
            "totalPages": total_pages,
            "hasMore": safe_page < total_pages,
            "checks": [dict(r) for r in rows],
        }

    @_pooled_read
    def read_statement_averages(
        self,
        *,
        codes: list[str] | None = None,
        company_ids: list[int] | None = None,
        chain_key: str = "",
        year: int = 2025,
    ) -> dict[str, Any]:
        """按当前链与请求名册的交集逐科目求均值。空数组代表空名册，省略名册才取全链。"""
        t0 = time.perf_counter()
        conn = self._conn()
        if codes is not None and company_ids is not None:
            raise ValueError("证券代码与企业 ID 不能同时指定")
        if company_ids is not None:
            if not isinstance(company_ids, list) or any(
                type(cid) is not int or not 0 < cid < 2**63 for cid in company_ids
            ):
                raise ValueError("companyIds 必须为正整数数组")
            selected = set(company_ids)
        elif codes is not None:
            if not isinstance(codes, list) or any(not isinstance(code, str) for code in codes):
                raise ValueError("codes 必须为证券代码字符串数组")
            selected = set()
            normalized = {security_code(code) for code in codes} - {""}
            for chunk in _iter_chunks(list(normalized)):
                ph = ",".join("?" for _ in chunk)
                selected.update(r[0] for r in conn.execute(
                    f"SELECT company_id FROM fr_company WHERE stock_code IN ({ph})", chunk
                ))
        else:
            selected = None

        if chain_key:
            # 主页名单包含跨链协入的企业，无论其主归属在哪条链，都只计一次。
            members = {r[0] for r in conn.execute(
                "SELECT company_id FROM fr_company_chain WHERE chain_code=?", (normalize_chain_code(chain_key),)
            )}
            selected = members if selected is None else selected & members
        elif selected is None:
            selected = {r[0] for r in conn.execute("SELECT company_id FROM fr_company")}
        cids = sorted(selected)

        bs_cols = [col for _, col in BS_DISPLAY_SPEC]
        is_cols = [col for _, _, col in IS_DISPLAY_SPEC]
        cf_cols = [col for _, col in CF_DISPLAY_SPEC]

        bs_rows: list[sqlite3.Row] = []
        is_rows: list[sqlite3.Row] = []
        cf_rows: list[sqlite3.Row] = []
        for chunk in _iter_chunks(cids):
            ph = ",".join("?" for _ in chunk)
            params_common = [year, *chunk]
            bs_rows.extend(
                conn.execute(
                    f"""
                    SELECT company_id, {", ".join(bs_cols)}
                    FROM fr_balance_sheet
                    WHERE scope = 'consolidated' AND period_type = 'FY' AND fiscal_year = ?
                      AND company_id IN ({ph})
                    """,
                    params_common,
                ).fetchall()
            )
            is_rows.extend(
                conn.execute(
                    f"""
                    SELECT company_id, {", ".join(is_cols)}
                    FROM fr_income_statement
                    WHERE scope = 'consolidated' AND period_type = 'FY' AND fiscal_year = ?
                      AND company_id IN ({ph})
                    """,
                    params_common,
                ).fetchall()
            )
            cf_rows.extend(
                conn.execute(
                    f"""
                    SELECT company_id, {", ".join(cf_cols)}
                    FROM fr_cash_flow
                    WHERE scope = 'consolidated' AND period_type = 'FY' AND fiscal_year = ?
                      AND company_id IN ({ph})
                    """,
                    params_common,
                ).fetchall()
            )

        def averages(rows, columns):
            means = []
            counts = []
            for col in columns:
                values = []
                for row in rows:
                    value = row[col]
                    if col == "debt_ratio" and value is None:
                        ta, na = row["total_assets"], row["net_assets"]
                        if ta is not None and na is not None:
                            value = safe_div(ta - na, ta)
                    if value is not None and math.isfinite(value):
                        values.append(value)
                if col == "debt_ratio" and len(values) > 5:
                    values = [v for v in values if -5 <= v <= 5] or values
                counts.append(len(values))
                means.append(rnd(sum(values) / len(values), 4) if values else None)
            return means, counts

        bs_avg, bs_counts = averages(bs_rows, bs_cols)
        is_avg, is_counts = averages(is_rows, is_cols)
        cf_avg, cf_counts = averages(cf_rows, cf_cols)
        sample_count = len({r["company_id"] for rows in (bs_rows, is_rows, cf_rows) for r in rows})
        self._log_slow(
            "read_statement_averages",
            (time.perf_counter() - t0) * 1000.0,
            SLOW_MS_LIST,
            sample_count,
        )
        return {
            "year": year,
            "scope": "consolidated",
            "sampleCount": sample_count,
            "bsSampleCount": len(bs_rows),
            "isSampleCount": len(is_rows),
            "cfSampleCount": len(cf_rows),
            "bsCounts": bs_counts,
            "isCounts": is_counts,
            "cfCounts": cf_counts,
            "bsAvg": bs_avg,
            "isAvg": is_avg,
            "cfAvg": cf_avg,
        }

    @_pooled_read
    def explain_core_queries(self, year: int = 2025) -> dict[str, list[str]]:
        """输出核心查询的 EXPLAIN QUERY PLAN，供上线前评审与自动化测试核验索引命中。"""
        conn = self._conn()
        queries = {
            "companies_page_by_chain_rev": (
                """
                SELECT c.company_id
                FROM fr_company c
                JOIN fr_company_chain cc ON cc.company_id = c.company_id
                LEFT JOIN fr_company_period_kpi k25
                  ON k25.company_id = c.company_id AND k25.period_code = ? AND k25.period_type = 'FY'
                WHERE cc.chain_code = 'ic' AND cc.is_primary = 1
                ORDER BY (k25.revenue IS NULL) ASC, k25.revenue DESC, c.company_id ASC
                LIMIT 30 OFFSET 0
                """,
                (str(year),),
            ),
            "fts5_search": (
                """
                SELECT c.company_id
                FROM fr_company c
                JOIN fr_company_chain cc ON cc.company_id = c.company_id AND cc.is_primary = 1
                JOIN fr_company_fts fts ON fts.company_id = c.company_id
                WHERE fts.search_text MATCH '"中 微"'
                LIMIT 20
                """,
                (),
            ),
            "reconciliation_page": (
                """
                SELECT period_code, scope, check_code, status
                FROM fr_reconciliation_check
                WHERE company_id = 1 AND period_code = ? AND status = 'pass'
                ORDER BY id ASC
                LIMIT 30 OFFSET 0
                """,
                (str(year),),
            ),
        }
        plans: dict[str, list[str]] = {}
        for name, (sql, params) in queries.items():
            rows = conn.execute(f"EXPLAIN QUERY PLAN {sql}", params).fetchall()
            plans[name] = [r["detail"] for r in rows]
        return plans
