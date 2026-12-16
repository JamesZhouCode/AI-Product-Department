"""五页基础分析表（doc/基础分析表20261201.xlsx）解析器。

支持：
- 按表头自动识别「本部 / 合并报表」与多报告期（2023年、2024年、2025年、2026年半年报及未来扩期）；
- 自动去重模板中第 21/22 行重复的「流动负债合计」；
- 兼容 Sheet 4 名称「营业收入构成」（模板）与「主营业务收入构成」（填充表）；
- 同时支持从文件路径或字节流（HTTP 上传）解析。
"""

from __future__ import annotations

import io
import re
from pathlib import Path
from typing import Any

from finreport_store import parse_period_code, safe_div, security_code, to_float, zip_company_name, zip_stock_code

# Sheet 1：基础报表-资产负债表（27 个模板标准列，含别名）
BS_LABEL_TO_COL: dict[str, str] = {
    "总资产": "total_assets",
    "资产总计": "total_assets",
    "净资产": "net_assets",
    "所有者权益合计": "net_assets",
    "股东权益合计": "net_assets",
    "资产负债率（%）": "debt_ratio",
    "资产负债率(%)": "debt_ratio",
    "资产负债率": "debt_ratio",
    "流动资产合计": "current_assets_total",
    "货币资金": "cash",
    "交易性金融资产": "trading_financial_assets",
    "应收账款": "accounts_receivable",
    "预付账款": "prepayments",
    "预付款项": "prepayments",
    "其他应收款": "other_receivables",
    "存货": "inventory",
    "存款": "inventory",
    "非流动资产合计": "noncurrent_assets_total",
    "长期股权投资": "long_term_equity_investment",
    "可供出售金融资产": "available_for_sale_financial_assets",
    "固定资产": "fixed_assets",
    "在建工程": "construction_in_progress",
    "无形资产": "intangible_assets",
    "流动负债合计": "current_liabilities_total",
    "短期借款": "short_term_borrowings",
    "应付账款": "accounts_payable",
    "预收账款": "advances_from_customers",
    "预收款项": "advances_from_customers",
    "其他应付款": "other_payables",
    "非流动负债合计": "noncurrent_liabilities_total",
    "长期借款": "long_term_borrowings",
    "长期应付款": "long_term_payables",
    "实收资本": "paid_in_capital",
    "股本": "paid_in_capital",
    "资本公积": "capital_reserve",
    "未分配利润": "retained_earnings",
    # 可选扩展行（如未来模板增列）
    "归母净资产": "parent_equity",
    "归属于母公司所有者权益合计": "parent_equity",
    "一年内到期的非流动负债": "current_portion_noncurrent_liab",
    "应付债券": "bonds_payable",
}

# Sheet 2：基础报表-利润表（27 个模板标准列，含别名）
IS_LABEL_TO_COL: dict[str, str] = {
    "营业收入": "revenue",
    "营业总收入": "revenue",
    "营业成本": "cost_of_revenue",
    "营业总成本": "cost_of_revenue",
    "毛利润": "gross_profit",
    "税金及附加": "taxes_and_surcharges",
    "期间费用": "period_expenses",
    "费用": "period_expenses",
    "销售费用": "selling_expenses",
    "管理费用": "admin_expenses",
    "研发费用": "rd_expenses",
    "财务费用": "finance_expenses",
    "其中：利息费用": "interest_expense",
    "其中:利息费用": "interest_expense",
    "利息费用": "interest_expense",
    "利息收入": "interest_income",
    "核心经营利润": "core_operating_profit",
    "非核心经营损益合计": "noncore_operating_items",
    "其他收益": "other_income",
    "投资收益": "investment_income",
    "公允价值变动收益": "fair_value_change_income",
    "信用减值损失": "credit_impairment_loss",
    "资产减值损失": "asset_impairment_loss",
    "资产处置收益": "asset_disposal_income",
    "营业利润": "operating_profit",
    "营业外收入": "nonoperating_income",
    "营业外支出": "nonoperating_expense",
    "利润总额": "total_profit",
    "所得税费用": "income_tax_expense",
    "净利润": "net_profit",
    "归属于母公司股东的净利润": "parent_net_profit",
    "归属于母公司所有者的净利润": "parent_net_profit",
    "归母净利润": "parent_net_profit",
    "少数股东损益": "minority_profit",
}

# Sheet 3：基础报表-现金流量表（33 个模板标准列，含别名）
CF_LABEL_TO_COL: dict[str, str] = {
    "经营活动现金净流量": "operating_net_cashflow",
    "经营活动产生的现金流量净额": "operating_net_cashflow",
    "销售商品、提供劳务收到的现金": "cash_from_sales",
    "收到的税费返还": "tax_refunds",
    "收到其他与经营活动有关的现金": "other_operating_cash_in",
    "经营活动现金流入小计": "operating_cash_in_total",
    "购买商品、接受劳务支付的现金": "cash_for_goods_services",
    "支付给职工以及为职工支付的现金": "cash_to_employees",
    "支付的各项税费": "cash_for_taxes",
    "支付其他与经营活动有关的现金": "other_operating_cash_out",
    "经营活动现金流出小计": "operating_cash_out_total",
    "投资活动产生的现金流量净额": "investing_net_cashflow",
    "投资活动现金净流量": "investing_net_cashflow",
    "收回投资收到的现金": "cash_recover_investments",
    "取得投资收益收到的现金": "cash_investment_returns",
    "处置固定资产、无形资产和其他长期资产收回的现金净额": "cash_dispose_long_assets",
    "处置子公司及其他营业单位收到的现金净额": "cash_dispose_subsidiaries",
    "收到其他与投资活动有关的现金": "other_investing_cash_in",
    "投资活动现金流入小计": "investing_cash_in_total",
    "购建固定资产、无形资产和其他长期资产支付的现金": "cash_construct_long_assets",
    "投资支付的现金": "cash_investments_paid",
    "取得子公司及其他营业单位支付的现金净额": "cash_acquire_subsidiaries",
    "支付其他与投资活动有关的现金": "other_investing_cash_out",
    "投资活动现金流出小计": "investing_cash_out_total",
    "筹资活动产生的现金流量净额": "financing_net_cashflow",
    "筹资活动现金净流量": "financing_net_cashflow",
    "吸收投资收到的现金": "cash_investments_received",
    "其中：子公司吸收少数股东投资收到的现金": "cash_minority_investments",
    "其中:子公司吸收少数股东投资收到的现金": "cash_minority_investments",
    "取得借款收到的现金": "cash_borrowings_received",
    "收到其他与筹资活动有关的现金": "other_financing_cash_in",
    "筹资活动现金流入小计": "financing_cash_in_total",
    "偿还债务支付的现金": "cash_debt_repaid",
    "分配股利、利润或偿付利息支付的现金": "cash_dividends_interest",
    "其中：子公司支付给少数股东的股利、利润": "cash_minority_dividends",
    "其中:子公司支付给少数股东的股利、利润": "cash_minority_dividends",
    "支付其他与筹资活动有关的现金": "other_financing_cash_out",
    "筹资活动现金流出小计": "financing_cash_out_total",
    # 可选扩展行
    "折旧": "depreciation",
    "摊销": "amortization",
}


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    return str(value).replace("\u3000", " ").strip()


def _detect_statement_columns(ws: Any) -> list[tuple[int, str, str]]:
    """从 R03（本部/合并报表）与 R04（2023年/2024年/2025年/2026年半年报）识别各数据列。

    返回 [(col_idx_1based, scope, period_code), ...]，自动跳过「变动」列。
    """
    scope_by_col: dict[int, str] = {}
    current_scope: str | None = None
    for col in range(2, ws.max_column + 1):
        h3 = _clean_text(ws.cell(3, col).value)
        if "本部" in h3 or "母公司" in h3:
            current_scope = "parent"
        elif "合并" in h3:
            current_scope = "consolidated"
        if current_scope:
            scope_by_col[col] = current_scope

    detected: list[tuple[int, str, str]] = []
    for col in range(2, ws.max_column + 1):
        h4 = _clean_text(ws.cell(4, col).value)
        if not h4 or "变动" in h4 or "同比" in h4:
            continue
        scope = scope_by_col.get(col)
        if not scope:
            continue
        try:
            p_code, _, _ = parse_period_code(h4)
        except ValueError:
            continue
        detected.append((col, scope, p_code))
    return detected


def _parse_statement_sheet(
    ws: Any, label_map: dict[str, str]
) -> tuple[str, dict[tuple[str, str], dict[str, float | None]]]:
    """解析资产负债表 / 利润表 / 现金流量表 Sheet。"""
    note = _clean_text(ws.cell(2, 1).value)
    col_defs = _detect_statement_columns(ws)
    out: dict[tuple[str, str], dict[str, float | None]] = {}
    for _, scope, p_code in col_defs:
        out.setdefault((p_code, scope), {})

    seen_cols: set[str] = set()
    for r in range(5, ws.max_row + 1):
        raw_label = _clean_text(ws.cell(r, 1).value)
        if not raw_label:
            continue
        col_name = label_map.get(raw_label)
        if not col_name:
            # 去掉中间多余空格再试一次
            compact = re.sub(r"\s+", "", raw_label)
            col_name = label_map.get(compact)
        if not col_name:
            continue
        # 去重（例如模板资产负债表 R21/R22 重复的「流动负债合计」，保留首次出现非空优先）
        already = col_name in seen_cols
        seen_cols.add(col_name)
        for col_idx, scope, p_code in col_defs:
            val = to_float(ws.cell(r, col_idx).value)
            bucket = out[(p_code, scope)]
            if not already or bucket.get(col_name) is None:
                bucket[col_name] = val

    # 去除全空期次
    filtered = {k: v for k, v in out.items() if any(x is not None for x in v.values())}
    return note, filtered


def _parse_revenue_sheet(ws: Any) -> tuple[str, list[dict[str, Any]]]:
    """解析 Sheet 4（营业收入构成 / 主营业务收入构成）全部报告期（含 2026H1）。"""
    note = _clean_text(ws.cell(2, 1).value)
    top_start = None
    bot_start = None
    main_end = ws.max_row + 1
    for r in range(1, ws.max_row + 1):
        c1 = _clean_text(ws.cell(r, 1).value)
        if re.match(r"^(?:\d{4}\s*年\s*)?(?:分项补充披露|独立维度核对)", c1):
            main_end = r
            break
        c2 = _clean_text(ws.cell(r, 2).value)
        if ("产品" in c1 or "业务" in c1 or "分类" in c1) and "营业收入" in c2:
            top_start = r + 2
        elif ("产品" in c1 or "业务" in c1 or "分类" in c1) and "毛利" in c2:
            bot_start = r + 2
    if top_start is None:
        return note, []

    top_end = (bot_start - 2) if bot_start else main_end

    def detect_block_cols(title_row: int, period_row: int) -> dict[str, list[tuple[int, str]]]:
        """返回 {metric_key: [(col_idx, period_code), ...]}。"""
        metric_by_col: dict[int, str] = {}
        cur_metric: str | None = None
        for col in range(2, ws.max_column + 1):
            t = _clean_text(ws.cell(title_row, col).value)
            if t:
                if "营业收入" in t:
                    cur_metric = "revenue"
                elif "收入占比" in t:
                    cur_metric = "revenue_share"
                elif "营业成本" in t:
                    cur_metric = "cost"
                elif "毛利率" in t:
                    cur_metric = "gross_margin"
                elif "毛利贡献" in t:
                    cur_metric = "gross_profit_share"
                elif "毛利" in t:
                    cur_metric = "gross_profit"
            if cur_metric:
                metric_by_col[col] = cur_metric

        grouped: dict[str, list[tuple[int, str]]] = {}
        for col in range(2, ws.max_column + 1):
            h = _clean_text(ws.cell(period_row, col).value)
            if not h or "变动" in h or "同比" in h:
                continue
            metric = metric_by_col.get(col)
            if not metric:
                continue
            try:
                p_code, _, _ = parse_period_code(h)
            except ValueError:
                continue
            grouped.setdefault(metric, []).append((col, p_code))
        return grouped

    top_cols = detect_block_cols(top_start - 2, top_start - 1)
    bot_cols = detect_block_cols(bot_start - 2, bot_start - 1) if bot_start else {}

    # 上下两块独立按同名行的出现次序配对。先编号再过滤空期，避免跨年串行。
    by_prod: dict[tuple[str, int], dict[str, dict[str, float | None]]] = {}
    skip_labels = {"合计", "总计", "小计", "按产品线分类", "按业务分类", "按地区分类"}
    for start, end, columns in ((top_start, top_end, top_cols), (bot_start, main_end, bot_cols)):
        if start is None:
            continue
        occurrences: dict[str, int] = {}
        for r in range(start, end):
            name = _clean_text(ws.cell(r, 1).value)
            if not name or name in skip_labels:
                continue
            occurrences[name] = occurrences.get(name, 0) + 1
            periods = by_prod.setdefault((name, occurrences[name]), {})
            for metric, col_list in columns.items():
                for col_idx, p_code in col_list:
                    periods.setdefault(p_code, {})[metric] = to_float(ws.cell(r, col_idx).value)

    all_periods = sorted(
        {p for pmap in by_prod.values() for p in pmap.keys()}
    )
    fy_periods = sorted(p for p in all_periods if not any(tag in p for tag in ("H1", "Q1", "Q3")))
    latest_fy = fy_periods[-1] if fy_periods else None

    rows: list[dict[str, Any]] = []
    for idx, ((name, seq), pmap) in enumerate(by_prod.items()):
        # 判断该产品线是否在所有期间全空（模板未填占位，如「租赁收入」）
        has_any_val = any(
            any(pmap.get(p, {}).get(m) is not None for m in ("revenue", "cost", "gross_profit"))
            for p in pmap
        )
        if not has_any_val:
            # 记一条 is_unfilled=1 占位记录（挂在最新完整年报期，便于前端提示）
            if latest_fy:
                rows.append(
                    {
                        "period_code": latest_fy,
                        "product_name": name,
                        "product_seq": seq,
                        "revenue": None,
                        "revenue_share": None,
                        "cost": None,
                        "gross_profit": None,
                        "gross_margin": None,
                        "gross_profit_share": None,
                        "display_order": idx,
                        "is_unfilled": True,
                        "caliber_flag": "",
                    }
                )
            continue

        # 判断跨年口径变更标记（仅在最新完整年报出现 -> new_period；最新完整年报消失 -> legacy_only）
        active_fys = [
            p
            for p in fy_periods
            if any(pmap.get(p, {}).get(m) is not None for m in ("revenue", "cost", "gross_profit"))
        ]
        caliber_flag = ""
        if latest_fy and len(fy_periods) >= 2:
            if active_fys == [latest_fy]:
                caliber_flag = "new_period"
            elif latest_fy not in active_fys and active_fys:
                caliber_flag = "legacy_only"

        for p_code, mvals in pmap.items():
            rev = mvals.get("revenue")
            cost = mvals.get("cost")
            gp = mvals.get("gross_profit")
            gm = mvals.get("gross_margin")
            rs = mvals.get("revenue_share")
            gs = mvals.get("gross_profit_share")
            if all(v is None for v in (rev, cost, gp, gm, rs, gs)):
                continue
            if gp is None and rev is not None and cost is not None:
                gp = rev - cost
            if gm is None and gp is not None and rev is not None:
                gm = safe_div(gp, rev)
            rows.append(
                {
                    "period_code": p_code,
                    "product_name": name,
                    "product_seq": seq,
                    "revenue": rev,
                    "revenue_share": rs,
                    "cost": cost,
                    "gross_profit": gp,
                    "gross_margin": gm,
                    "gross_profit_share": gs,
                    "display_order": idx,
                    "is_unfilled": False,
                    "caliber_flag": caliber_flag,
                }
            )

    return note, rows


class NotFinReportWorkbookError(ValueError):
    """总览、质检表等非企业报表，批量导入可跳过。残缺的企业报表不能用此异常。"""


_REQUIRED_SHEETS = ("基础报表-资产负债表", "基础报表-利润表", "基础报表-现金流量表")


def _check_statement_sheets(names: list[str], file_name: str) -> None:
    missing = [name for name in _REQUIRED_SHEETS if name not in names]
    if not missing:
        return
    # 即使文件改过名，只要还能认出报表页签，就不能当作普通附件跳过。
    stem = Path(file_name.replace("\\", "/")).stem
    report_tabs = any(
        name.startswith("基础报表") or name.strip() in (
            "资产负债表", "利润表", "现金流量表", "主营业务收入构成", "营业收入构成", "原始底稿(元)"
        )
        for name in names
    )
    summary_name = re.search(r"汇总|质检|总览|清单", stem)
    report_name = re.search(r"基础分析表|财报|报表|年报|季报|(?<!\d)\d{5,6}(?!\d)", stem)
    if report_tabs or (report_name and not summary_name):
        raise ValueError(f"企业财报缺少必要页签 {'、'.join(missing)}，请检查模板和页签名称。")
    raise NotFinReportWorkbookError(f"未识别到企业基础报表页签（当前页签：{names}）")


def _short_name_hint(stem: str) -> str:
    # 提取简称提示：如「中国天楹_000035.SZ_基础分析表」→「中国天楹」
    parts = [p.strip() for p in re.split(r"[_－—]+", stem) if p.strip()]
    for part in parts:
        if re.fullmatch(r"\d{1,6}(?:\.(?:SH|SZ|BJ|HK))?", part, flags=re.IGNORECASE):
            continue
        if any(kw in part for kw in ("财报分析", "基础分析表", "利润结构", "年报", "半年报")):
            continue
        return part
    return ""


# 明确带 .HK 才接受短码，避免把 2025 等报告期当作证券代码。
_SYMBOL = r"(?:[0-9]{1,4}\.HK|[0-9]{5,6}(?:\.(?:SH|SZ|BJ|HK))?)"
_FILE_CODE = re.compile(rf"(?<![0-9A-Za-z])({_SYMBOL})(?![0-9A-Za-z])", re.I)
_TITLE_CODE = re.compile(rf"[（(]\s*({_SYMBOL})\s*[)）]", re.I)


def _workbook_issuer(wb: Any, file_name: str) -> tuple[str, str, str, str]:
    """单户、命令行和 ZIP 使用相同的三表表头、文件名及交易所校验。"""
    path = Path(file_name.replace("\\", "/"))
    short_hint = _short_name_hint(path.stem)
    codes = []
    names = []
    for sheet in _REQUIRED_SHEETS:
        title = re.split(r"[｜|]", _clean_text(wb[sheet].cell(1, 1).value))[0].strip()
        codes.extend(_TITLE_CODE.findall(title))
        names.append(_TITLE_CODE.sub("", title).strip())
    company = next((n for n in names if n.endswith("公司")), names[0])
    legal_names = {zip_company_name(n) for n in names if n.endswith("公司")}
    if len(legal_names) > 1:
        raise ValueError("三张主表的企业全称冲突，请检查工作簿。")
    if legal_names:
        company = zip_company_name(company)

    file_codes = _FILE_CODE.findall(path.stem)
    codes.extend(file_codes)
    if not codes:
        # 兼容「000035.SZ_中国天楹/基础分析表.xlsx」，不从上级目录猜代码。
        codes = [c for c in _FILE_CODE.findall(path.parent.name) if "." in c]
    if file_codes and legal_names:
        prefix = path.stem.split(file_codes[0], 1)[0].strip(" _-")
        prefix = re.sub(r"^\d{1,4}[_-]", "", prefix)
        if prefix.endswith("公司"):
            # 文件名常将公司名称内的括号换成下划线，首个下划线之前的部分不是简称。
            if zip_company_name(prefix) not in (company, company.replace("（", "_").replace("）", "_")):
                raise ValueError("文件名与报表内的企业全称冲突，请核对文件。")
            short_hint = company

    normalized = [security_code(value) for value in codes]
    markets = {value.split(".")[1].upper() for value in codes if "." in value}
    if "" in normalized or len({zip_stock_code(c) for c in normalized}) > 1 or len(markets) > 1:
        raise ValueError("文件名或主表中的证券代码、交易所冲突，请核对文件。")
    code = normalized[0] if normalized else ""
    market = "HK" if len(code) == 5 else next(iter(markets), "")
    return company, code, f"{code}.{market}" if market else "", short_hint


def parse_basic_workbook(
    source: str | Path | bytes, *, file_name: str | None = None, zip_member: bool = False
) -> dict[str, Any]:
    """解析五页基础分析表。保留 zip_member 参数兼容原调用方，单户与整包使用同一套主体校验。"""
    import openpyxl

    if isinstance(source, (bytes, bytearray)):
        wb = openpyxl.load_workbook(io.BytesIO(source), data_only=True)
    else:
        wb = openpyxl.load_workbook(source, data_only=True)

    try:
        names = wb.sheetnames
        name_source = file_name or (str(source) if not isinstance(source, (bytes, bytearray)) else "")
        _check_statement_sheets(names, name_source)
        bs_sheet, is_sheet, cf_sheet = _REQUIRED_SHEETS
        rev_sheet = next(
            (s for s in ("主营业务收入构成", "营业收入构成") if s in names), None
        )

        company_title, stock_code, stock_symbol, short_hint = _workbook_issuer(wb, name_source)
        template_ver = "v2_20261201" if "原始底稿(元)" in names else "basic_20261201"

        bs_note, bs_data = _parse_statement_sheet(wb[bs_sheet], BS_LABEL_TO_COL)
        is_note, is_data = _parse_statement_sheet(wb[is_sheet], IS_LABEL_TO_COL)
        cf_note, cf_data = _parse_statement_sheet(wb[cf_sheet], CF_LABEL_TO_COL)

        rev_note = ""
        rev_prod_rows: list[dict[str, Any]] = []
        if rev_sheet:
            rev_note, rev_prod_rows = _parse_revenue_sheet(wb[rev_sheet])

        return {
            "templateVer": template_ver,
            "companyTitle": company_title,
            "shortNameHint": short_hint,
            "stockCode": stock_code,
            "stockSymbol": stock_symbol,
            "notes": {
                "bs": bs_note,
                "is": is_note,
                "cf": cf_note,
                "rev": rev_note,
            },
            "bs": bs_data,
            "is": is_data,
            "cf": cf_data,
            "rev_prod_rows": rev_prod_rows,
        }
    finally:
        wb.close()
