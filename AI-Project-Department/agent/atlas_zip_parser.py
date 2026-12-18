"""产业图谱数据包（ZIP）后端解析器。

口径与前端旧版解析器（frontend/src/features/admin/atlasDataSource.js）保持一致：
- 先校验压缩包文件名是否为约定的 11 张表；
- 逐张工作簿流式读取（openpyxl read_only），解析企业 / 关系 / 骨架 / 营销 / 事件等；
- 输出与旧版前端提交给 `/api/atlas/file/<id>/data` 相同的 payload：
  {"data": {...}, "details": {companyId: {...}}}。

后端解析可以避免把几十上百 MB 的解析结果塞进浏览器 localStorage，也避免浏览器端
长时间占用内存；上传失败时原有数据保持不变。
"""

from __future__ import annotations

import io
import itertools
import math
import re
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from openpyxl import load_workbook

# ---------------------------------------------------------------------------
# 压缩包表名校验（与前端 atlasZipPackage.js 同口径）
# ---------------------------------------------------------------------------

ZIP_TABLES: list[dict[str, str]] = [
    {"key": "skeleton", "label": "产业链骨架", "pattern": r"骨架|环节表|环节清单"},
    {"key": "marketing", "label": "企业营销信息表", "pattern": r"营销|中收"},
    {"key": "bidding", "label": "招投标信息表", "pattern": r"招投标|招标|中标|投标"},
    {"key": "bonds", "label": "债券信息表", "pattern": r"债券"},
    {"key": "techRating", "label": "科技型企业评级", "pattern": r"科技型企业|评级"},
    {"key": "inclusiveLimit", "label": "普惠授信额度", "pattern": r"普惠|授信"},
    {"key": "exhibitions", "label": "展会信息", "pattern": r"展会"},
    {"key": "projects", "label": "项目信息表", "pattern": r"项目"},
    {"key": "capital", "label": "资本市场波动", "pattern": r"资本市场|资本波动|资本"},
    {"key": "relations", "label": "企业关系", "pattern": r"关系|客户|供应商|股东|投资"},
    {"key": "companies", "label": "企业信息表", "pattern": r"企业|公司|清单|图谱"},
]

ZIP_TABLE_COUNT = len(ZIP_TABLES)
_SPREADSHEET_RE = re.compile(r"\.(xlsx|xls)$", re.IGNORECASE)
_JUNK_RE = re.compile(
    r"(^|/)(__MACOSX/|\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)", re.IGNORECASE
)


def _decode_member_name(info: zipfile.ZipInfo) -> str:
    name = info.filename
    if info.flag_bits & 0x800:
        return name.replace("\\", "/")
    # 未标记 UTF-8 的压缩包：Python 按 cp437 解码，尝试还原成 GBK 中文文件名。
    try:
        raw = name.encode("cp437")
    except UnicodeEncodeError:
        return name.replace("\\", "/")
    for encoding in ("gbk", "utf-8"):
        try:
            return raw.decode(encoding).replace("\\", "/")
        except UnicodeDecodeError:
            continue
    return name.replace("\\", "/")


def validate_zip_tables(package: zipfile.ZipFile) -> tuple[dict[str, str], list[str]]:
    """校验 11 张表文件名。返回 (key -> zip member name, problems)。"""
    files: list[tuple[str, str]] = []
    for info in package.infolist():
        if info.is_dir():
            continue
        name = _decode_member_name(info)
        if not name or name.endswith("/"):
            continue
        if _JUNK_RE.search(name):
            continue
        if not _SPREADSHEET_RE.search(name):
            continue
        files.append((name, name.split("/")[-1]))

    matched: dict[str, str] = {}
    unknown: list[str] = []
    duplicates: list[str] = []
    for name, short in files:
        table = next(
            (item for item in ZIP_TABLES if re.search(item["pattern"], short)),
            None,
        )
        if not table:
            unknown.append(short)
            continue
        key = table["key"]
        if key in matched:
            duplicates.append(short)
            continue
        matched[key] = name

    missing = [item["label"] for item in ZIP_TABLES if item["key"] not in matched]
    problems: list[str] = []
    if missing:
        problems.append(f"缺少 {len(missing)} 张表：{'、'.join(missing)}")
    if unknown:
        problems.append(
            f"这 {len(unknown)} 个文件名不属于约定的 {ZIP_TABLE_COUNT} 张表：{'、'.join(unknown)}"
        )
    if duplicates:
        problems.append(f"同一类表出现多份：{'、'.join(duplicates)}")
    return matched, problems


# ---------------------------------------------------------------------------
# 通用字段 / 别名（与前端 parser 一一对应）
# ---------------------------------------------------------------------------


def normalize_cell(value: Any) -> str:
    text = "" if value is None else str(value)
    return re.sub(r"[（）()\s·.。、“”‘’\"'：:_\n\r]", "", text).lower()


def chain_key(label: Any) -> str:
    return re.sub(r"[\s·•・\-—_/、,，.。()（）]", "", normalize_cell(label))


def cell_value(row: list[str], index: int | None) -> str:
    if index is None or index < 0 or index >= len(row):
        return ""
    return str(row[index] or "").strip()


def pick_column(header: list[str], aliases: list[str]) -> int | None:
    for alias in aliases:
        key = normalize_cell(alias)
        if not key:
            continue
        for index, cell in enumerate(header):
            if normalize_cell(cell) == key:
                return index
    return None


def _field_for(cell: Any, aliases: list[str]) -> bool:
    key = normalize_cell(cell)
    if not key:
        return False
    return any(normalize_cell(alias) == key for alias in aliases)


def find_header_row(rows: list[list[str]], aliases: dict[str, list[str]]) -> int:
    groups = list(aliases.values())
    for index, row in enumerate(rows[:12]):
        matched = sum(1 for cell in row if any(_field_for(cell, group) for group in groups))
        if matched >= 2:
            return index
    return -1


def _split_header(
    rows: Any, aliases: dict[str, list[str]]
) -> tuple[list[str] | None, Iterator[list[str]] | None]:
    """从流式行迭代器中探测表头，返回 (header, 表头之后的数据行迭代器)。

    只缓存前 12 行用于表头识别，后续数据边读边解析，避免把几十万行关系表
    一次性转成二维数组吃满内存。
    """
    iterator = iter(rows)
    probe: list[list[str]] = []
    for row in iterator:
        probe.append(row)
        if len(probe) >= 12:
            break
    header_index = find_header_row(probe, aliases)
    if header_index < 0:
        return None, None
    header = probe[header_index]
    data_iter = itertools.chain(probe[header_index + 1:], iterator)
    return header, data_iter


def columns_for(header: list[str], aliases: dict[str, list[str]]) -> dict[str, int]:
    columns: dict[str, int] = {}
    for field, group in aliases.items():
        index = pick_column(header, group)
        if index is not None:
            columns[field] = index
    return columns


COLUMN_ALIASES: dict[str, list[str]] = {
    "name": ["企业名称", "公司名称", "客户名称", "企业", "公司", "name", "companyname"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证", "creditcode"],
    "chain": [
        "一级环节", "产业链", "一级链", "主要环节", "主环节", "所属环节", "环节",
        "chain", "level1",
    ],
    "mainChain": ["主要环节", "主环节", "所属环节"],
    "sectorAll": ["全部环节", "所有环节", "环节集合"],
    "sectorExact": ["二级环节"],
    "sectorDetail": ["三级环节", "三级节点", "三级链"],
    "sector": [
        "细分领域", "细分行业", "子环节", "二级链", "主营/技术定位", "主营技术定位",
        "sector", "level2",
    ],
    "listed": [
        "上市", "上市标识", "是否上市", "上市状态", "上市与否", "企业性质", "listed",
        "companytype", "type",
    ],
    "stockCode": ["证券代码", "股票代码", "stockcode"],
    "province": ["省", "省份", "注册省", "所在省", "province"],
    "city": ["市", "城市", "注册市", "所在市", "city"],
    "coordinates": ["经纬度", "经纬度坐标", "坐标", "lnglat", "coordinates"],
    "address": ["注册地址", "地址", "办公地址", "企业地址", "address"],
    "tier": [
        "分层", "客户分层", "企业分层", "分层结果", "企业分档", "客户分档", "梯队",
        "层次", "企业层次", "tier",
    ],
    "status": ["营业状态", "经营状态", "status"],
    "position": ["境内/境外", "境内外", "境内境外"],
    "companyProfile": [
        "公司概况/公司简介", "公司简介", "公司概况", "企业简介", "企业概况", "简介", "profile",
    ],
    "mainBusiness": ["主要业务", "主营业务", "主营描述", "mainbusiness", "business"],
    "keyTechnology": ["关键技术", "核心技术", "技术方向", "主营技术", "keytechnology", "keytech"],
    "actualController": ["实际控制人", "实控人", "控制人", "controller"],
    "executives": ["高管任职/主要人员", "高管任职", "主要人员", "高管情况", "高管", "executives"],
    "scorePosition": ["行业地位"],
    "scoreShare": ["市场份额"],
    "scoreTech": ["技术壁垒"],
    "scoreLinkValue": ["环节价值"],
    "scoreScale": ["规模盈利"],
    "scorePurity": ["主业纯度"],
    "scoreCustomer": ["客户结构"],
    "scoreTotal": ["总分", "七维总分", "合计得分"],
}

TIERING_SCORE_FIELDS = {
    "position": "scorePosition",
    "tech": "scoreTech",
    "share": "scoreShare",
    "scale": "scoreScale",
    "customer": "scoreCustomer",
    "linkValue": "scoreLinkValue",
    "purity": "scorePurity",
}

COMPANY_DETAIL_FIELDS = [
    "companyProfile", "mainBusiness", "keyTechnology", "actualController", "executives",
    "location", "address", "topShareholders",
]

CAPITAL_ALIASES = {
    "name": ["工商全称", "企业名称", "公司名称", "工商名称"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证"],
    "exchange": ["交易所", "证券市场"],
    "type": ["资本波动类型", "资本事件类型", "融资类型", "事件类型"],
    "amount": ["拟融资金额(亿元)", "拟融资金额（亿元）", "拟融资金额", "融资金额", "募集资金"],
    "acceptedAt": ["受理日期", "受理时间", "申报日期", "事件日期"],
    "stockCode": ["证券代码", "股票代码"],
    "chain": ["一级环节"],
    "sector": ["二级环节"],
    "tier": ["分层"],
}

BID_ALIASES = {
    "name": ["企业工商名称", "工商全称", "企业名称", "公司名称", "工商名称"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证"],
    "role": ["角色类型"],
    "originalName": ["原始名称"],
    "date": ["公告日期", "发布日期"],
    "noticeType": ["公告类型"],
    "title": ["公告标题"],
    "projectName": ["项目名称"],
    "province": ["省份"],
    "city": ["城市"],
    "procurement": ["采购方式"],
    "budget": ["预算金额"],
    "amount": ["中标金额"],
    "tenderee": ["招标方(原文)", "招标方（原文）", "招标方"],
    "winner": ["中标方(原文)", "中标方（原文）", "中标方"],
    "source": ["信息来源"],
}

BOND_ALIASES = {
    "name": ["发行人", "发行人名称", "发行主体", "发行方"],
    "creditCode": ["统一社会信用代码", "发行人统一社会信用代码", "信用代码"],
    "title": ["债券名称", "债券项目名称", "债券全称"],
    "variety": ["品种", "债券类别", "债券类型"],
    "category": ["产品类别", "资产类别"],
    "scale": [
        "计划发行规模(亿元)", "计划发行规模（亿元）", "申报规模(亿元)", "申报规模（亿元）",
        "计划发行金额(亿元)", "计划发行金额（亿元）", "发行规模",
    ],
    "status": ["项目状态", "审核状态"],
    "acceptedAt": ["受理日期", "申报日期"],
    "updatedAt": ["更新日期", "最新更新日期"],
    "province": ["省份(推断)", "省份（推断）", "发行人省份", "省份"],
    "industry": ["所属行业"],
    "underwriter": ["承销商/管理人", "承销商", "主承销商"],
    "code": ["项目编号", "项目ID"],
}

PROJECT_ALIASES = {
    "name": ["工商全称", "企业名称", "公司名称", "工商名称"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证"],
    "type": ["项目类型", "项目级别", "项目类别"],
    "projectName": ["项目名称", "重大项目", "项目清单"],
    "startedAt": [
        "项目开始时间（关键时间）", "项目开始时间(关键时间)", "项目开始时间", "关键时间", "开始时间",
    ],
    "note": ["备注", "说明"],
}

MARKETING_ALIASES = {
    "name": ["工商全称", "企业名称", "公司名称", "客户名称", "工商名称"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证"],
    "marketed": ["已营销", "营销中", "是否营销", "是否营销中", "营销状态"],
    "account": ["已开户", "有开户", "是否开户"],
    "deposit": ["已存款", "有存款", "是否存款", "是否有存款"],
    "depositLevel": ["存款级别", "存款等级", "存款分层", "存款档位"],
    "loan": ["已贷款", "有贷款", "是否贷款", "是否有贷款"],
    "loanLevel": ["贷款级别", "贷款等级", "贷款分层", "贷款档位"],
    "fee": ["存在中收", "已中收", "是否中收", "中收", "中间业务收入"],
    "feeLevel": ["中收级别", "中收等级", "中间业务收入级别"],
    "settlement": [
        "有重点产品结算", "重点产品结算", "是否重点产品结算", "重点产品结算情况",
        "已重点产品结算", "重点结算产品类型", "重点结算产品", "结算产品类型",
    ],
    "settlementLevel": [
        "重点产品结算级别", "重点产品结算等级", "结算级别", "结算等级", "结算产品级别",
    ],
    "log": ["营销日志", "营销记录", "营销过程", "营销过程记录", "营销情况", "营销日志/记录"],
}

INCLUSIVE_ALIASES = {
    "name": ["企业名称", "工商全称", "公司名称", "客户名称", "企业"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证"],
    "limit": [
        "普惠主动授信（万）", "普惠主动授信(万)", "普惠主动授信（万元）", "普惠主动授信(万元)",
        "普惠主动授信", "普惠授信额度（万）", "普惠授信额度（万元）", "普惠授信额度",
        "主动授信额度（万）", "主动授信（万）", "授信额度（万）", "授信额度",
    ],
    "corporateLimit": [
        "对公主动授信（万）", "对公主动授信(万)", "对公主动授信（万元）", "对公主动授信(万元)",
        "对公主动授信", "对公主动授信额度（万）", "对公主动授信额度(万)", "对公主动授信额度（万元）",
        "对公主动授信额度(万元)", "对公主动授信额度", "对公授信额度（万）", "对公授信额度（万元）",
        "对公授信额度", "对公授信（万）", "对公授信（万元）", "对公授信",
    ],
}

TECH_RATING_ALIASES = {
    "name": ["企业名称", "工商全称", "公司名称", "客户名称", "企业"],
    "creditCode": ["统一社会信用代码", "信用代码", "统一社会信用代码证"],
    "rating": [
        "科技型企业“1+N”综合评级", "科技型企业\"1+N\"综合评级", "科技型企业1+N综合评级",
        "“1+N”综合评级", "1+N综合评级", "科技型企业综合评级", "科技型企业评级", "综合评级",
    ],
    "score": [
        "科技型企业“1+N”综合评分", "科技型企业\"1+N\"综合评分", "科技型企业1+N综合评分",
        "“1+N”综合评分", "1+N综合评分", "科技型企业综合评分", "科技型企业评分", "综合评分",
    ],
}

SKELETON_ALIASES = {
    "industry": ["行业", "产业", "产业链", "行业名称"],
    "order": ["序号", "顺序", "排序", "序", "编号"],
    "chain": ["一级环节", "产业链环节", "一级节点", "环节名称", "环节"],
    "sector": ["二级环节", "二级节点", "细分环节", "环节细分"],
    "detail": ["三级环节", "三级节点", "三级链"],
}

RELATION_ALIASES = {
    "anchor": ["企业名称", "公司", "name", "companyname"],
    "customer": ["客户名称", "客户企业", "客户", "customer"],
    "supplier": ["供应商名称", "供应商企业", "供应商", "supplier"],
    "shareholder": ["股东名称", "股东", "shareholder"],
    "investee": ["被投企业", "被投资企业", "投资企业", "investee"],
    "amount": ["合作金额(万元)", "合作金额（万元）", "合作金额", "投资金额(万元)", "认缴出资额(万元)"],
    "ratio": ["占比(%)", "占比（%）", "占比", "出资比例", "投资比例"],
    "date": ["最后关联日期", "关联日期", "出资日期", "成立日期"],
    "source": ["数据来源", "来源", "source"],
    "detail": ["说明", "备注", "项目/备注"],
}

RELATION_SHEET_ALIASES = {
    **COLUMN_ALIASES,
    **RELATION_ALIASES,
    **CAPITAL_ALIASES,
    **PROJECT_ALIASES,
    **BID_ALIASES,
    **BOND_ALIASES,
    **MARKETING_ALIASES,
    **SKELETON_ALIASES,
    **INCLUSIVE_ALIASES,
    **TECH_RATING_ALIASES,
}

QUALIFICATION_TAGS = [
    ("highTech", ["高新技术企业标识", "高新技术企业（是/否）", "高新技术企业", "高新技术"]),
    ("techSme", ["科技型中小企业标识", "科技型中小企业（是/否）", "科技型中小企业", "科技型中小"]),
    ("littleGiant", [
        "专精特新小巨人企业标识", "专精特新小巨人企业（是/否）", "专精特新小巨人企业",
        "专精特新小巨人", "小巨人企业", "小巨人（是/否）", "小巨人",
    ]),
    ("srdiSme", ["专精特新中小企业标识", "专精特新中小企业（是/否）", "专精特新中小企业", "专精特新中小"]),
    ("techInnovationDemo", [
        "国家技术创新示范企业标识", "国家技术创新示范企业（是/否）", "国家技术创新示范企业",
        "技术创新示范企业", "技术创新示范",
    ]),
    ("manufacturingChampion", [
        "国家级制造业单项冠军企业标识", "国家级制造业单项冠军企业（是/否）",
        "国家级制造业单项冠军企业", "国家级制造业单项冠军", "制造业单项冠军",
    ]),
    ("innovativeSme", ["创新型中小企业标识", "创新型中小企业（是/否）", "创新型中小企业", "创新型中小"]),
]

QUALIFICATION_TRUE_VALUES = {
    "是", "有", "√", "✓", "true", "yes", "y", "1", "符合", "已认定", "认定",
}
QUALIFICATION_FALSE_PREFIXES = ["否", "无", "未", "不", "非", "没有", "no", "n", "false", "0"]

LISTED_TRUE = {"上市", "是", "yes", "y", "true", "1", "a股", "上市公司", "已上市"}
LISTED_FALSE_PREFIXES = ["否", "未上市", "非上市", "不上市", "无", "no", "n", "false", "0", "未挂牌"]
LISTED_TRUE_HINTS = [
    "上市", "a股", "h股", "港股", "美股", "科创板", "创业板", "北交所", "主板", "中小板",
]

TIER_ALIASES = [
    ("leader", ["头部", "龙头", "龙一", "头部企业", "龙头企业"]),
    ("core", ["骨干", "腰部", "中部", "核心", "骨干企业", "腰部企业", "中部企业"]),
    ("tail", ["长尾", "尾部", "长尾企业", "尾部企业"]),
]

MARKETING_FALSE_PREFIXES = ["否", "未", "无", "不", "非", "没有", "no", "n", "false", "0"]
MARKETING_TRUE_VALUES = {
    "是", "有", "已", "已营销", "已开户", "已存款", "已贷款", "存在", "达成",
    "yes", "y", "true", "1", "√", "✓",
}

PALETTE_COLORS = [
    "#1769e0", "#0b6e8a", "#4b79aa", "#bd8968", "#0f6e56", "#687db0",
    "#ba7517", "#4d9b8d", "#534ab7", "#7c8da0", "#2e7d8f", "#8a6a3d",
]

SUPPLY_RELATION_TYPES = {"客户", "供应商", "供应", "经销"}

GROUP_LABELS = {
    "integrated-circuit": "集成电路",
    "storage": "储能产业",
    "compute": "算力产业",
    "power": "电力装备（含储能）",
    "biomed": "生物医药",
    "ai": "人工智能",
}

INDUSTRY_GROUP_ALIASES = {
    "集成电路": "integrated-circuit",
    "集成电路产业链": "integrated-circuit",
    "集成电路一级": "integrated-circuit",
    "电力装备含储能": "power",
    "电力装备": "power",
    "储能产业": "storage",
    "储能产业链": "storage",
    "储能": "storage",
    "生物医药": "biomed",
    "生物医药产业链": "biomed",
    "人工智能": "ai",
    "人工智能产业链": "ai",
    "算力产业": "compute",
    "算力产业链": "compute",
    "算力": "compute",
    "计算产业": "compute",
}


def industry_group_for(industry: Any) -> str:
    text = re.sub(r"[（）()\s·。.、”“‘’：:_]", "", str(industry or "").strip().lower())
    if text in GROUP_LABELS:
        return text
    return INDUSTRY_GROUP_ALIASES.get(text, text)


def industry_label_for(industry: Any) -> str:
    group = industry_group_for(industry)
    return GROUP_LABELS.get(group, str(industry or "集成电路"))


# ---------------------------------------------------------------------------
# 单元格归一工具
# ---------------------------------------------------------------------------


def clean_credit_code(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if re.fullmatch(r"[-—–_/\\.,，。;；:：\s]+", text):
        return ""
    return text


def parse_coordinate_cell(value: Any) -> dict | None:
    text = str(value or "").strip()
    if not text:
        return None
    match = re.fullmatch(r"(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)", text)
    if not match:
        return None
    lng = float(match.group(1))
    lat = float(match.group(2))
    if lng < -180 or lng > 180 or lat < -90 or lat > 90:
        return None
    return {
        "lng": int(lng) if lng.is_integer() else lng,
        "lat": int(lat) if lat.is_integer() else lat,
        "coordinateSystem": "Excel 原始坐标",
        "precision": "Excel 经纬度",
        "source": "管理员上传 Excel",
    }


def split_sectors(value: Any, keep_slash: bool = False) -> list[str]:
    pattern = r"[;；、,，\n\r]" if keep_slash else r"[;；、,，\n\r/]"
    return [item.strip() for item in re.split(pattern, str(value or "")) if item.strip()]


def parse_score_cell(value: Any) -> float | None:
    text = re.sub(r",", "", str(value or "")).strip()
    if not text or re.fullmatch(r"[-—–]+", text):
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    if not math.isfinite(number):
        return None
    return int(number) if number.is_integer() else number


def parse_limit_wan(value: Any) -> float | int | str | None:
    """解析授信额度（单位：万元）。

    支持单值（5,000 / 5000 万 / 1 亿）与区间（0-6000 / 5000-1亿）：
    单值返回万元数值；区间把两端折算为万元后返回「下限-上限」字符串；
    空值、占位符（—）与无法识别的写法返回 None。
    """
    text = re.sub(r"[,，\s元]", "", str(value or ""))
    if not text:
        return None
    single = re.fullmatch(r"(\d+(?:\.\d+)?)(亿|万)?", text)
    if single:
        number = float(single.group(1))
        if single.group(2) == "亿":
            number *= 10000
        if not math.isfinite(number):
            return None
        return int(number) if number.is_integer() else number
    match = re.fullmatch(
        r"(\d+(?:\.\d+)?)(亿|万)?[-~～—–至](\d+(?:\.\d+)?)(亿|万)?",
        text,
    )
    if not match:
        return None

    def to_wan(raw: str, unit: str | None) -> float:
        return float(raw) * (10000 if unit == "亿" else 1)

    low = to_wan(match.group(1), match.group(2))
    high = to_wan(match.group(3), match.group(4))
    if not (math.isfinite(low) and math.isfinite(high)):
        return None

    def fmt(number: float) -> str:
        if number.is_integer():
            return str(int(number))
        return f"{number:.4f}".rstrip("0").rstrip(".")

    return f"{fmt(low)}-{fmt(high)}"


def is_listed_value(raw: Any) -> bool:
    key = normalize_cell(raw)
    if not key:
        return False
    if key in LISTED_TRUE:
        return True
    if any(key.startswith(word) for word in LISTED_FALSE_PREFIXES):
        return False
    return any(word in key for word in LISTED_TRUE_HINTS)


def parse_tier(raw: Any) -> str:
    key = normalize_cell(raw)
    if not key:
        return ""
    for value, aliases in TIER_ALIASES:
        if any(key.startswith(alias) for alias in aliases):
            return value
    return ""


def is_qualification_yes(value: Any) -> bool:
    key = normalize_cell(value)
    if not key:
        return False
    if key in QUALIFICATION_TRUE_VALUES:
        return True
    if any(key == prefix or key.startswith(prefix) for prefix in QUALIFICATION_FALSE_PREFIXES):
        return False
    return "是" in key or "有" in key


def pick_qualification_column(header: list[str], aliases: list[str]) -> int | None:
    exact = pick_column(header, aliases)
    if exact is not None:
        return exact
    cells = [normalize_cell(cell) for cell in header]
    keys = sorted(
        (normalize_cell(alias) for alias in aliases if normalize_cell(alias)),
        key=len,
        reverse=True,
    )
    for key in keys:
        for index, cell in enumerate(cells):
            if cell.startswith(key):
                return index
    return None


def parse_qualifications(row: list[str], qual_columns: dict[str, int]) -> dict | None:
    if not qual_columns:
        return None
    result: dict[str, bool] = {}
    for key, index in qual_columns.items():
        if is_qualification_yes(cell_value(row, index)):
            result[key] = True
    return result or None


def company_columns(header: list[str]) -> dict[str, Any]:
    columns: dict[str, Any] = {}
    for field, aliases in COLUMN_ALIASES.items():
        index = pick_column(header, aliases)
        if index is not None:
            columns[field] = index
    qualifications: dict[str, int] = {}
    for key, aliases in QUALIFICATION_TAGS:
        index = pick_qualification_column(header, aliases)
        if index is not None:
            qualifications[key] = index
    if qualifications:
        columns["qualifications"] = qualifications
    return columns


def normalize_capital_amount(value: Any) -> str:
    text = re.sub(r"[,，\s]", "", str(value or "")).strip()
    if not text:
        return ""
    try:
        number = float(text)
    except ValueError:
        return ""
    if not math.isfinite(number) or number <= 0:
        return ""
    rounded = round(number * 10000) / 10000
    return str(int(rounded)) if float(rounded).is_integer() else str(rounded)


def normalize_bond_scale(value: Any) -> str:
    text = re.sub(r"[,，\s]", "", str(value or "")).strip()
    if not text:
        return ""
    try:
        number = float(text)
    except ValueError:
        return text
    if not math.isfinite(number):
        return text
    rounded = round(number * 10000) / 10000
    return str(int(rounded)) if float(rounded).is_integer() else str(rounded)


def iso_date(year: int, month: int, day: int) -> str:
    if month < 1 or month > 12 or day < 1 or day > 31:
        return ""
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return ""


def normalize_event_date(value: Any) -> str:
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value or "").strip()
    if not text:
        return ""
    short = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{2}|\d{4})", text)
    if short:
        year = 2000 + int(short.group(3)) if len(short.group(3)) == 2 else int(short.group(3))
        normalized = iso_date(year, int(short.group(1)), int(short.group(2)))
        if normalized:
            return normalized
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[ T].*)?", text):
        return text[:10]
    if not re.fullmatch(r"\d{5}(?:\.\d+)?", text):
        return text
    serial = float(text)
    if not math.isfinite(serial) or serial < 20000 or serial > 80000:
        return text
    return (date(1899, 12, 30) + timedelta(days=serial)).isoformat()


def is_marketing_yes(value: Any) -> bool:
    text = normalize_cell(value)
    if not text:
        return False
    if text in MARKETING_TRUE_VALUES:
        return True
    if any(text == prefix or text.startswith(prefix) for prefix in MARKETING_FALSE_PREFIXES):
        return False
    return "是" in text or "有" in text


def is_settlement_yes(value: Any) -> bool:
    text = normalize_cell(value)
    if not text:
        return False
    if any(text == prefix or text.startswith(prefix) for prefix in MARKETING_FALSE_PREFIXES):
        return False
    return True


def normalize_marketing_level(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if re.fullmatch(r"[1-4]", text):
        return "ABCD"[int(text) - 1]
    return text[:12]


def normalize_marketing_log(value: Any) -> str:
    text = re.sub(r"\r\n?", "\n", str(value or "")).strip()
    if not text:
        return ""
    if re.fullmatch(r"(无|暂无|没有|空|[-—/／\\]+|n/a)", text, re.IGNORECASE):
        return ""
    return text[:2000]


# ---------------------------------------------------------------------------
# 工作簿读取辅助（openpyxl read_only 流式）
# ---------------------------------------------------------------------------


def _excel_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        if value.hour == 0 and value.minute == 0 and value.second == 0 and value.microsecond == 0:
            return value.date().isoformat()
        return value.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return ""
        if value.is_integer():
            return str(int(value))
        # 对齐前端 SheetJS「General」格式：10 位有效数字，普通量级不用科学计数法。
        if abs(value) >= 1e-9 and abs(value) < 1e11:
            text = f"{value:.10g}"
            if "e" in text or "E" in text:
                text = f"{value:.10f}".rstrip("0").rstrip(".")
            return text
        return f"{value:.10g}"
    return str(value)


def _sheet_rows(ws) -> Iterator[list[str]]:
    for raw in ws.iter_rows(values_only=True):
        row = [_excel_text(cell) for cell in raw]
        while row and not str(row[-1]).strip():
            row.pop()
        if not row or all(not str(cell).strip() for cell in row):
            continue
        yield row


def _open_workbook_from_bytes(data: bytes):
    return load_workbook(io.BytesIO(data), read_only=True, data_only=True)


# ---------------------------------------------------------------------------
# 各表解析
# ---------------------------------------------------------------------------


def to_company(row: list[str], columns: dict[str, Any], index: int, industry_label: str) -> dict | None:
    name = cell_value(row, columns.get("name"))
    if not name:
        return None
    main_chain = cell_value(row, columns.get("mainChain"))
    chain = cell_value(row, columns.get("chain")) or main_chain or "待研判"
    credit_code = clean_credit_code(cell_value(row, columns.get("creditCode")))
    province = cell_value(row, columns.get("province"))
    city = cell_value(row, columns.get("city"))
    listed = is_listed_value(cell_value(row, columns.get("listed")))
    tier = parse_tier(cell_value(row, columns.get("tier")))
    stock_code = cell_value(row, columns.get("stockCode"))
    status = cell_value(row, columns.get("status"))
    position = cell_value(row, columns.get("position"))
    point = parse_coordinate_cell(cell_value(row, columns.get("coordinates")))
    address = cell_value(row, columns.get("address"))
    details: dict[str, Any] = {}
    for field in COMPANY_DETAIL_FIELDS:
        if field in ("location", "topShareholders"):
            continue
        value = cell_value(row, columns.get(field))
        if value:
            details[field] = value
    qualifications = parse_qualifications(row, columns.get("qualifications") or {})

    tier_scores: dict[str, Any] = {}
    for key, field in TIERING_SCORE_FIELDS.items():
        score = parse_score_cell(cell_value(row, columns.get(field)))
        if score is not None:
            tier_scores[key] = score
    sheet_total = parse_score_cell(cell_value(row, columns.get("scoreTotal")))
    if sheet_total is not None:
        tier_scores["total"] = sheet_total
    has_score_columns = "scoreTotal" in columns or any(
        field in columns for field in TIERING_SCORE_FIELDS.values()
    )

    sectors = split_sectors(cell_value(row, columns.get("sectorExact")), keep_slash=True)
    if not sectors:
        sectors = split_sectors(cell_value(row, columns.get("sectorAll")))
    if not sectors:
        sectors = split_sectors(cell_value(row, columns.get("sector")))
    if not sectors:
        sectors = [main_chain or "细分环节待补齐"]
    tertiary_sectors = split_sectors(cell_value(row, columns.get("sectorDetail")), keep_slash=True)
    node_sectors = tertiary_sectors or sectors

    classifications = []
    for sector_index, sector in enumerate(node_sectors):
        entry: dict[str, Any] = {
            "chain": chain,
            "sector": sector,
            "secondary": sectors[sector_index] if sector_index < len(sectors) else (sectors[0] if sectors else ""),
            "source": "管理员上传 Excel",
            "confidence": 1,
        }
        if tertiary_sectors:
            entry["tertiary"] = sector
        classifications.append(entry)

    company: dict[str, Any] = {
        "id": f"cp-{credit_code}" if credit_code else f"xl-{index + 1}",
        "name": name,
        "normalizedName": name,
        "aliases": [name],
        "creditCode": credit_code,
        "companyType": "listed" if listed else "ordinary",
        "tags": ["上市企业"] if listed else [],
        "primaryIndustry": industry_label,
        "industry": industry_label,
        "chain": chain,
        "level1": [chain],
        "level2": sectors,
        "secondaryIndustry": chain,
        "sector": node_sectors[0],
        "secondarySector": sectors[0],
        "tertiarySector": tertiary_sectors[0] if tertiary_sectors else "",
        "classifications": classifications,
        "classificationStatus": "mapped",
        "classificationMethod": "管理员上传",
        "classificationSource": "管理员上传 Excel",
        "mapDisplay": True,
        "source": "管理员上传 Excel",
    }
    if tertiary_sectors:
        company["level3"] = tertiary_sectors
    if tier:
        company["tier"] = tier
    if has_score_columns:
        company["tierScores"] = tier_scores
        company["scoreSource"] = "管理员上传 Excel"
    if qualifications:
        company["qualifications"] = qualifications
    if stock_code:
        company["stockCode"] = stock_code
    if status:
        company["businessStatus"] = status
    if position:
        company["domestic"] = position
    if province or city:
        company["region"] = {"province": province, "city": city, "district": ""}
    if point:
        company["location"] = point
        company["locationStatus"] = "verified"
        company["locationSource"] = "管理员上传 Excel"
    else:
        company["locationStatus"] = ""
        company["locationSource"] = ""
    if address:
        company["address"] = address
        company["addressSource"] = "管理员上传 Excel"
    company.update(details)
    return company


def parse_company_rows(rows: Any, industry_label: str) -> list[dict]:
    header, data_iter = _split_header(rows, COLUMN_ALIASES)
    if header is None:
        raise ValueError("未找到「企业名称」表头，请使用模板或检查列名")
    if pick_column(header, COLUMN_ALIASES["name"]) is None:
        raise ValueError("未找到「企业名称」表头，请使用模板或检查列名")
    columns = company_columns(header)
    seen: set[str] = set()
    companies: list[dict] = []
    for row in data_iter:
        company = to_company(row, columns, len(companies), industry_label)
        if not company or company["name"] in seen:
            continue
        seen.add(company["name"])
        companies.append(company)
    if not companies:
        raise ValueError("Excel 中没有解析到任何企业，请检查「企业名称」列")
    return companies


def parse_relation_rows(rows: Any, sheet_name: str) -> list[dict]:
    if re.search(r"汇总|口径|说明", sheet_name):
        return []
    header, data_iter = _split_header(rows, RELATION_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, RELATION_ALIASES)
    anchor_col = columns.get("anchor")
    if anchor_col is None:
        return []
    pair_defs: list[tuple[int, int, str]] = []
    if "customer" in columns:
        pair_defs.append((anchor_col, columns["customer"], "客户"))
    if "supplier" in columns:
        pair_defs.append((columns["supplier"], anchor_col, "供应商"))
    if "shareholder" in columns:
        pair_defs.append((columns["shareholder"], anchor_col, "股东"))
    if "investee" in columns:
        pair_defs.append((anchor_col, columns["investee"], "对外投资"))
    if not pair_defs:
        return []

    relations: list[dict] = []
    seen: set[str] = set()
    for row in data_iter:
        for from_index, to_index, rel_type in pair_defs:
            from_name = cell_value(row, from_index)
            to_name = cell_value(row, to_index)
            if not from_name or not to_name or from_name == to_name:
                continue
            key = f"{from_name}::{to_name}::{rel_type}"
            if key in seen:
                continue
            seen.add(key)
            relations.append({
                "id": f"xl-rel-{len(relations) + 1}",
                "from": from_name,
                "to": to_name,
                "relationType": rel_type,
                "relationLabel": rel_type,
                "amount": cell_value(row, columns.get("amount")),
                "sharePct": cell_value(row, columns.get("ratio")),
                "relDate": cell_value(row, columns.get("date")),
                "sourceTable": sheet_name,
                "source": cell_value(row, columns.get("source")) or "管理员上传 Excel",
                "description": cell_value(row, columns.get("detail")),
                "scope": "in-chain",
            })
    return relations


def parse_skeleton_rows(rows: Any) -> dict:
    header, data_iter = _split_header(rows, SKELETON_ALIASES)
    if header is None:
        return {"chainOrder": [], "chainSectors": {}, "chainTertiary": {}}
    columns = columns_for(header, SKELETON_ALIASES)
    entries = []
    for index, row in enumerate(data_iter):
        label = cell_value(row, columns.get("chain"))
        if not label:
            continue
        raw_order = cell_value(row, columns.get("order"))
        try:
            order = float(raw_order)
            if not math.isfinite(order):
                order = math.inf
        except ValueError:
            order = math.inf
        entries.append({
            "label": label,
            "sector": cell_value(row, columns.get("sector")),
            "detail": cell_value(row, columns.get("detail")),
            "order": order,
            "index": index,
        })
    entries.sort(key=lambda item: (item["order"], item["index"]))

    seen: set[str] = set()
    chain_order: list[str] = []
    sector_map: dict[str, dict] = {}
    tertiary_map: dict[str, dict] = {}
    for entry in entries:
        key = normalize_cell(entry["label"])
        if not key:
            continue
        if key not in seen:
            seen.add(key)
            chain_order.append(entry["label"])
            sector_map[key] = {"chain": entry["label"], "sectors": [], "seen": set()}
        if not entry["sector"]:
            continue
        bucket = sector_map[key]
        sector_key = chain_key(entry["sector"])
        if not sector_key or sector_key in bucket["seen"]:
            continue
        bucket["seen"].add(sector_key)
        bucket["sectors"].append(entry["sector"])
    for entry in entries:
        if not entry["detail"]:
            continue
        key = normalize_cell(entry["label"])
        if not key:
            continue
        if key not in tertiary_map:
            tertiary_map[key] = {"chain": entry["label"], "groups": {}}
        bucket = tertiary_map[key]
        group_key = chain_key(entry["sector"]) or "__none__"
        if group_key not in bucket["groups"]:
            bucket["groups"][group_key] = {
                "label": entry["sector"] or "",
                "items": [],
                "seen": set(),
            }
        group = bucket["groups"][group_key]
        item_key = chain_key(entry["detail"])
        if not item_key or item_key in group["seen"]:
            continue
        group["seen"].add(item_key)
        group["items"].append(entry["detail"])

    chain_sectors = {
        bucket["chain"]: bucket["sectors"]
        for bucket in sector_map.values()
        if bucket["sectors"]
    }
    chain_tertiary: dict[str, dict[str, list[str]]] = {}
    for bucket in tertiary_map.values():
        groups = {
            group["label"]: group["items"]
            for group in bucket["groups"].values()
            if group["label"] and group["items"]
        }
        if groups:
            chain_tertiary[bucket["chain"]] = groups
    return {
        "chainOrder": chain_order,
        "chainSectors": chain_sectors,
        "chainTertiary": chain_tertiary,
    }


def merge_chain_tertiary(target: dict, source: dict) -> None:
    for chain, groups in (source or {}).items():
        chain_id = chain_key(chain)
        if not chain_id or not isinstance(groups, dict):
            continue
        existing_chain = next((name for name in target if chain_key(name) == chain_id), chain)
        bucket = target.setdefault(existing_chain, {})
        for parent, items in groups.items():
            parent_id = chain_key(parent)
            if not parent_id:
                continue
            existing_parent = next((name for name in bucket if chain_key(name) == parent_id), parent)
            values = bucket.setdefault(existing_parent, [])
            for item in items or []:
                item_id = chain_key(item)
                if not item_id:
                    continue
                if any(chain_key(value) == item_id for value in values):
                    continue
                values.append(item)


def parse_inclusive_limit_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, INCLUSIVE_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, INCLUSIVE_ALIASES)
    records: list[dict] = []
    index_by_key: dict[str, int] = {}
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        if not name:
            continue
        limit_wan = parse_limit_wan(cell_value(row, columns.get("limit")))
        corporate_wan = parse_limit_wan(cell_value(row, columns.get("corporateLimit")))
        if limit_wan is None and corporate_wan is None:
            continue
        record = {
            "id": f"limit-{sheet_name or 'inclusive'}-{len(records) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            **({"limitWan": limit_wan} if limit_wan is not None else {}),
            **({"corporateLimitWan": corporate_wan} if corporate_wan is not None else {}),
        }
        key = tech_credit_key(record)
        if key in index_by_key:
            records[index_by_key[key]] = {**record, "id": records[index_by_key[key]]["id"]}
            continue
        index_by_key[key] = len(records)
        records.append(record)
    return records


def parse_tech_rating_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, TECH_RATING_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, TECH_RATING_ALIASES)
    records: list[dict] = []
    index_by_key: dict[str, int] = {}
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        if not name:
            continue
        rating = cell_value(row, columns.get("rating"))
        score_text = re.sub(r"[,，\s分]", "", cell_value(row, columns.get("score")))
        score = float(score_text) if re.fullmatch(r"-?\d+(?:\.\d+)?", score_text) else None
        if score is not None and score.is_integer():
            score = int(score)
        if not rating and score is None:
            continue
        record = {
            "id": f"rating-{sheet_name or 'tech'}-{len(records) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            "rating": rating,
            "score": score,
        }
        key = tech_credit_key(record)
        if key in index_by_key:
            records[index_by_key[key]] = {**record, "id": records[index_by_key[key]]["id"]}
            continue
        index_by_key[key] = len(records)
        records.append(record)
    return records


def tech_credit_key(record: dict) -> str:
    code = str(record.get("creditCode") or "").strip()
    if code:
        return f"c:{code}"
    return f"n:{normalize_cell(record.get('name'))}"


def parse_marketing_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, MARKETING_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, MARKETING_ALIASES)
    records: list[dict] = []
    index_by_key: dict[str, int] = {}
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        if not name:
            continue
        record = {
            "id": f"mkt-{sheet_name or 'marketing'}-{len(records) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            "marketed": is_marketing_yes(cell_value(row, columns.get("marketed"))),
            "account": is_marketing_yes(cell_value(row, columns.get("account"))),
            "deposit": is_marketing_yes(cell_value(row, columns.get("deposit"))),
            "depositLevel": normalize_marketing_level(cell_value(row, columns.get("depositLevel"))),
            "loan": is_marketing_yes(cell_value(row, columns.get("loan"))),
            "loanLevel": normalize_marketing_level(cell_value(row, columns.get("loanLevel"))),
            "fee": is_marketing_yes(cell_value(row, columns.get("fee"))),
            "feeLevel": normalize_marketing_level(cell_value(row, columns.get("feeLevel"))),
            "settlement": is_settlement_yes(cell_value(row, columns.get("settlement"))),
            "settlementLevel": normalize_marketing_level(cell_value(row, columns.get("settlementLevel"))),
            "log": normalize_marketing_log(cell_value(row, columns.get("log"))),
        }
        key = marketing_record_key(record)
        if key in index_by_key:
            records[index_by_key[key]] = {**record, "id": records[index_by_key[key]]["id"]}
            continue
        index_by_key[key] = len(records)
        records.append(record)
    return records


def marketing_record_key(record: dict) -> str:
    return str(record.get("creditCode") or "").strip() or str(record.get("name") or "").strip()


def parse_capital_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, CAPITAL_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, CAPITAL_ALIASES)
    events: list[dict] = []
    seen: set[str] = set()
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        if not name:
            continue
        event_type = cell_value(row, columns.get("type")) or "资本事件"
        accepted_at = normalize_event_date(cell_value(row, columns.get("acceptedAt")))
        amount = normalize_capital_amount(cell_value(row, columns.get("amount")))
        key = f"{name}::{event_type}::{accepted_at}::{amount}"
        if key in seen:
            continue
        seen.add(key)
        events.append({
            "id": f"cap-{sheet_name or 'event'}-{len(events) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            "exchange": cell_value(row, columns.get("exchange")),
            "type": event_type,
            "amount": amount,
            "acceptedAt": accepted_at,
            "stockCode": cell_value(row, columns.get("stockCode")),
            "chain": cell_value(row, columns.get("chain")),
            "sector": cell_value(row, columns.get("sector")),
            "tierLabel": cell_value(row, columns.get("tier")),
        })
    return events


def parse_project_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, PROJECT_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, PROJECT_ALIASES)
    events: list[dict] = []
    seen: set[str] = set()
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        if not name:
            continue
        project_name = cell_value(row, columns.get("projectName"))
        if not project_name:
            continue
        event_type = cell_value(row, columns.get("type")) or "项目"
        started_at = normalize_event_date(cell_value(row, columns.get("startedAt")))
        key = f"{name}::{project_name}::{started_at}::{event_type}"
        if key in seen:
            continue
        seen.add(key)
        events.append({
            "id": f"prj-{sheet_name or 'project'}-{len(events) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            "type": event_type,
            "projectName": project_name,
            "startedAt": started_at,
            "note": cell_value(row, columns.get("note")),
        })
    return events


def parse_bid_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, BID_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, BID_ALIASES)
    events: list[dict] = []
    seen: set[str] = set()
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        if not name:
            continue
        project_name = cell_value(row, columns.get("projectName"))
        if not project_name:
            continue
        role = cell_value(row, columns.get("role")) or "中标方"
        event_date = normalize_event_date(cell_value(row, columns.get("date")))
        title = cell_value(row, columns.get("title"))
        key = f"{name}::{role}::{project_name}::{event_date}::{title}"
        if key in seen:
            continue
        seen.add(key)
        events.append({
            "id": f"bid-{sheet_name or 'tender'}-{len(events) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            "role": role,
            "originalName": cell_value(row, columns.get("originalName")),
            "date": event_date,
            "noticeType": cell_value(row, columns.get("noticeType")),
            "title": title,
            "projectName": project_name,
            "province": cell_value(row, columns.get("province")),
            "city": cell_value(row, columns.get("city")),
            "procurement": cell_value(row, columns.get("procurement")),
            "budget": cell_value(row, columns.get("budget")),
            "amount": cell_value(row, columns.get("amount")),
            "tenderee": cell_value(row, columns.get("tenderee")),
            "winner": cell_value(row, columns.get("winner")),
            "source": cell_value(row, columns.get("source")),
        })
    return events


def parse_bond_rows(rows: Any, sheet_name: str) -> list[dict]:
    header, data_iter = _split_header(rows, BOND_ALIASES)
    if header is None:
        return []
    columns = columns_for(header, BOND_ALIASES)
    events: list[dict] = []
    seen: set[str] = set()
    for row in data_iter:
        name = cell_value(row, columns.get("name"))
        title = cell_value(row, columns.get("title"))
        if not name or not title:
            continue
        accepted_at = normalize_event_date(cell_value(row, columns.get("acceptedAt")))
        key = f"{name}::{title}::{accepted_at}"
        if key in seen:
            continue
        seen.add(key)
        events.append({
            "id": f"bond-{sheet_name or 'bond'}-{len(events) + 1}",
            "name": name,
            "creditCode": clean_credit_code(cell_value(row, columns.get("creditCode"))),
            "title": title,
            "variety": cell_value(row, columns.get("variety")),
            "category": cell_value(row, columns.get("category")),
            "scale": normalize_bond_scale(cell_value(row, columns.get("scale"))),
            "status": cell_value(row, columns.get("status")),
            "acceptedAt": accepted_at,
            "updatedAt": normalize_event_date(cell_value(row, columns.get("updatedAt"))),
            "province": cell_value(row, columns.get("province")),
            "industry": cell_value(row, columns.get("industry")),
            "underwriter": cell_value(row, columns.get("underwriter")),
            "code": cell_value(row, columns.get("code")),
            "market": sheet_name,
        })
    return events


# ---------------------------------------------------------------------------
# 表头分类判定（与前端一致）
# ---------------------------------------------------------------------------


def _is_capital_sheet(header: list[str]) -> bool:
    return (
        pick_column(header, CAPITAL_ALIASES["type"]) is not None
        and pick_column(header, CAPITAL_ALIASES["name"]) is not None
    )


def _is_bid_sheet(header: list[str]) -> bool:
    return (
        pick_column(header, BID_ALIASES["role"]) is not None
        and pick_column(header, BID_ALIASES["projectName"]) is not None
        and pick_column(header, BID_ALIASES["name"]) is not None
    )


def _is_bond_sheet(header: list[str]) -> bool:
    return (
        pick_column(header, BOND_ALIASES["name"]) is not None
        and pick_column(header, BOND_ALIASES["title"]) is not None
    )


def _is_project_sheet(header: list[str]) -> bool:
    return (
        pick_column(header, PROJECT_ALIASES["projectName"]) is not None
        and pick_column(header, PROJECT_ALIASES["name"]) is not None
    )


def _is_inclusive_limit_sheet(header: list[str]) -> bool:
    if pick_column(header, INCLUSIVE_ALIASES["name"]) is None:
        return False
    has_limit = pick_column(header, INCLUSIVE_ALIASES["limit"]) is not None
    has_corporate = pick_column(header, INCLUSIVE_ALIASES["corporateLimit"]) is not None
    if not (has_limit or has_corporate):
        return False
    return pick_column(header, COLUMN_ALIASES["chain"]) is None


def _is_tech_rating_sheet(header: list[str]) -> bool:
    if pick_column(header, TECH_RATING_ALIASES["name"]) is None:
        return False
    has_rating = pick_column(header, TECH_RATING_ALIASES["rating"]) is not None
    has_score = pick_column(header, TECH_RATING_ALIASES["score"]) is not None
    return (has_rating or has_score) and pick_column(header, COLUMN_ALIASES["chain"]) is None


def _is_marketing_sheet(header: list[str]) -> bool:
    if pick_column(header, MARKETING_ALIASES["name"]) is None:
        return False
    status_fields = ["marketed", "account", "deposit", "loan", "fee", "settlement"]
    hits = sum(1 for field in status_fields if pick_column(header, MARKETING_ALIASES[field]) is not None)
    return hits >= 2


def _is_skeleton_sheet(header: list[str]) -> bool:
    if pick_column(header, SKELETON_ALIASES["chain"]) is None:
        return False
    if pick_column(header, COLUMN_ALIASES["name"]) is not None:
        return False
    return (
        pick_column(header, SKELETON_ALIASES["order"]) is not None
        or pick_column(header, SKELETON_ALIASES["industry"]) is not None
    )


def _classify_sheet(header: list[str]) -> str:
    if _is_tech_rating_sheet(header):
        return "techRating"
    if _is_inclusive_limit_sheet(header):
        return "inclusiveLimit"
    if _is_marketing_sheet(header):
        return "marketing"
    if _is_bid_sheet(header):
        return "bidding"
    if _is_bond_sheet(header):
        return "bonds"
    if _is_project_sheet(header):
        return "projects"
    if _is_capital_sheet(header):
        return "capital"
    if _is_skeleton_sheet(header):
        return "skeleton"
    has_name = pick_column(header, COLUMN_ALIASES["name"]) is not None
    has_chain = (
        pick_column(header, COLUMN_ALIASES["chain"]) is not None
        or pick_column(header, COLUMN_ALIASES["sectorAll"]) is not None
        or pick_column(header, COLUMN_ALIASES["tier"]) is not None
    )
    peer_fields = [
        RELATION_ALIASES["customer"],
        RELATION_ALIASES["supplier"],
        RELATION_ALIASES["shareholder"],
        RELATION_ALIASES["investee"],
    ]
    has_relation_peer = any(pick_column(header, aliases) is not None for aliases in peer_fields)
    if not has_name or (not has_chain and not has_relation_peer):
        return ""
    return "companies" if has_chain else "relations"


# ---------------------------------------------------------------------------
# 挂载与 payload 构建
# ---------------------------------------------------------------------------


def attach_tech_credit(
    companies: list[dict],
    inclusive_limits: list[dict],
    tech_ratings: list[dict],
) -> None:
    def index_records(records: list[dict]) -> tuple[dict, dict]:
        by_code: dict[str, dict] = {}
        by_name: dict[str, dict] = {}
        for record in records:
            code = str(record.get("creditCode") or "").strip()
            if code:
                by_code[code] = record
            name = normalize_cell(record.get("name"))
            if name:
                by_name[name] = record
        return by_code, by_name

    limit_code, limit_name = index_records(inclusive_limits)
    rating_code, rating_name = index_records(tech_ratings)

    def lookup(by_code: dict, by_name: dict, company: dict) -> dict | None:
        code = str(company.get("creditCode") or "").strip()
        name = normalize_cell(company.get("name"))
        return (by_code.get(code) if code else None) or (by_name.get(name) if name else None)

    for company in companies:
        limit = lookup(limit_code, limit_name, company)
        rating = lookup(rating_code, rating_name, company)
        if not limit and not rating:
            continue
        if limit:
            if limit.get("limitWan") is not None:
                company["inclusiveLimit"] = limit["limitWan"]
            if limit.get("corporateLimitWan") is not None:
                company["corporateLimit"] = limit["corporateLimitWan"]
        if rating:
            if rating.get("rating"):
                company["techRating"] = rating["rating"]
            if rating.get("score") is not None:
                company["techRatingScore"] = rating["score"]


def marketing_state_from_record(record: dict) -> dict:
    reached = []
    for field, status in (
        ("marketed", "marketing"),
        ("account", "account"),
        ("deposit", "deposit"),
        ("loan", "loan"),
        ("fee", "fee"),
        ("settlement", "settlement"),
    ):
        if record.get(field):
            reached.append(status)
    order = ["none", "marketing", "account", "deposit", "loan", "fee", "settlement"]
    statuses = [key for key in reversed(order) if key in reached]
    return {
        "status": statuses[0] if statuses else "none",
        "statuses": statuses,
        "marketed": bool(record.get("marketed")),
        "account": bool(record.get("account")),
        "deposit": bool(record.get("deposit")),
        "loan": bool(record.get("loan")),
        "fee": bool(record.get("fee")),
        "settlement": bool(record.get("settlement")),
        "depositLevel": str(record.get("depositLevel") or ""),
        "loanLevel": str(record.get("loanLevel") or ""),
        "feeLevel": str(record.get("feeLevel") or ""),
        "settlementLevel": str(record.get("settlementLevel") or ""),
        "log": str(record.get("log") or "").strip(),
        "source": "企业营销信息表",
    }


def attach_marketing_states(companies: list[dict], records: list[dict]) -> None:
    if not companies or not records:
        return
    by_code: dict[str, dict] = {}
    by_name: dict[str, dict] = {}
    for record in records:
        code = str(record.get("creditCode") or "").strip()
        if code:
            by_code[code] = record
        name = str(record.get("name") or "").strip()
        if name:
            by_name[name] = record
    for company in companies:
        code = str(company.get("creditCode") or "").strip()
        name = str(company.get("name") or "").strip()
        matched = (by_code.get(code) if code else None) or by_name.get(name)
        if matched:
            company["marketing"] = marketing_state_from_record(matched)


def attach_events(companies: list[dict], events: list[dict], field: str, date_field: str) -> None:
    if not companies or not events:
        return
    by_code: dict[str, list[dict]] = {}
    by_name: dict[str, list[dict]] = {}
    for event in events:
        code = str(event.get("creditCode") or "").strip()
        if code:
            by_code.setdefault(code, []).append(event)
        name = str(event.get("name") or "").strip()
        if name:
            by_name.setdefault(name, []).append(event)
    for company in companies:
        code = str(company.get("creditCode") or "").strip()
        name = str(company.get("name") or "").strip()
        matched: list[dict] = []
        seen: set[int] = set()
        for bucket in (by_code.get(code) if code else None, by_name.get(name)):
            for event in bucket or []:
                marker = id(event)
                if marker in seen:
                    continue
                seen.add(marker)
                matched.append(event)
        if matched:
            company[field] = sorted(
                matched, key=lambda item: str(item.get(date_field) or ""), reverse=True
            )


def _share_number(value: Any) -> float:
    text = re.sub(r"[%％\s]", "", str(value or ""))
    try:
        return float(text)
    except ValueError:
        return -1.0


def _amount_number(value: Any) -> float:
    text = re.sub(r"[^\d.-]", "", str(value or ""))
    try:
        return float(text)
    except ValueError:
        return -1.0


def _normalize_name(value: Any) -> str:
    return re.sub(r"[（）()\s·.。、“”‘’]", "", str(value or "")).lower()


def attach_top_shareholders(companies: list[dict], relations: list[dict]) -> None:
    if not companies:
        return
    index: dict[str, list[dict]] = {}
    for relation in relations:
        rel_type = str(relation.get("relationType") or "")
        if rel_type not in ("股东", "股权"):
            continue
        key = _normalize_name(relation.get("to"))
        if not key:
            continue
        index.setdefault(key, []).append(relation)

    for company in companies:
        name = _normalize_name(company.get("name"))
        rows: list[dict] = []
        seen: set[str] = set()
        for relation in index.get(name, []):
            holder = str(relation.get("from") or "").strip()
            if not holder or holder == company.get("name"):
                continue
            key = _normalize_name(holder)
            if key in seen:
                continue
            seen.add(key)
            rows.append({
                "name": holder,
                "sharePct": relation.get("sharePct") or "",
                "amount": relation.get("amount") or "",
                "relDate": relation.get("relDate") or relation.get("relYear") or "",
                "sourceTable": relation.get("sourceTable") or "",
                "basis": relation.get("description") or "",
            })
        ordered = sorted(
            enumerate(rows),
            key=lambda pair: (
                -_share_number(pair[1]["sharePct"]),
                -_amount_number(pair[1]["amount"]),
                pair[0],
            ),
        )
        company["topShareholders"] = [row for _, row in ordered[:10]]


def build_company_detail_map(companies: list[dict]) -> dict[str, dict]:
    details: dict[str, dict] = {}
    for company in companies:
        company_id = company.get("id")
        if not company_id:
            continue
        entry = {
            field: company[field]
            for field in COMPANY_DETAIL_FIELDS
            if (field in company and (company[field] or field == "topShareholders"))
        }
        if entry:
            details[str(company_id)] = entry
    return details


def _common_subsequence_length(a: str, b: str) -> int:
    left = list(a)
    right = list(b)
    previous = [0] * (len(right) + 1)
    for i in range(1, len(left) + 1):
        current = [0] * (len(right) + 1)
        for j in range(1, len(right) + 1):
            current[j] = (
                previous[j - 1] + 1
                if left[i - 1] == right[j - 1]
                else max(previous[j], current[j - 1])
            )
        previous = current
    return previous[-1]


def _sector_similarity(a: Any, b: Any) -> float:
    left = chain_key(a)
    right = chain_key(b)
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    shorter = min(len(left), len(right))
    longer = max(len(left), len(right))
    if left in right or right in left:
        return shorter / longer
    return _common_subsequence_length(left, right) / longer


def _skeleton_sectors_for(chain: str, chain_sectors: dict) -> list[str]:
    key = chain_key(chain)
    if not key:
        return []
    for name, sectors in (chain_sectors or {}).items():
        if chain_key(name) == key:
            return list(sectors or [])
    best = None
    best_shared = 0
    for name in (chain_sectors or {}):
        other = chain_key(name)
        shared = 0
        while shared < len(key) and shared < len(other) and key[shared] == other[shared]:
            shared += 1
        if shared >= 4 and shared > best_shared:
            best = name
            best_shared = shared
    return list((chain_sectors or {}).get(best, []) or []) if best else []


def _skeleton_tertiary_groups_for(chain: str, chain_tertiary: dict) -> dict:
    key = chain_key(chain)
    if not key:
        return {}
    target = next((name for name in chain_tertiary or {} if chain_key(name) == key), None)
    if not target:
        best_shared = 0
        for name in chain_tertiary or {}:
            left = chain_key(name)
            shared = 0
            while shared < len(left) and shared < len(key) and left[shared] == key[shared]:
                shared += 1
            if shared >= 4 and shared > best_shared:
                target = name
                best_shared = shared
    groups = (chain_tertiary or {}).get(target) if target else None
    return groups if isinstance(groups, dict) else {}


def _skeleton_tertiary_for(chain: str, chain_tertiary: dict) -> list[str]:
    groups = _skeleton_tertiary_groups_for(chain, chain_tertiary)
    result: list[str] = []
    for items in groups.values():
        if isinstance(items, list):
            result.extend(item for item in items if item)
    return result


def _order_sectors_by_skeleton(sectors: list[str], order: list[str]) -> list[str]:
    items = list(sectors or [])
    refs = [ref for ref in (order or []) if ref]
    if len(items) < 2 or not refs:
        return items
    matched = []
    for index, sector in enumerate(items):
        rank = math.inf
        score = 0.0
        for ref_index, ref in enumerate(refs):
            value = _sector_similarity(sector, ref)
            if value > score + 1e-9:
                score = value
                rank = ref_index
        matched.append((sector, index, rank if score >= 0.45 else math.inf))
    matched.sort(key=lambda item: (item[2], item[1]))
    return [item[0] for item in matched]


def _order_groups_by_chain_order(groups: list[dict], chain_order: list[str]) -> list[dict]:
    order = [item for item in (chain_order or []) if item]
    if not order:
        return groups

    def rank_of(label: str) -> int | None:
        key = chain_key(label)
        if not key:
            return None
        for index, item in enumerate(order):
            if chain_key(item) == key:
                return index
        best: int | None = None
        for index, item in enumerate(order):
            other = chain_key(item)
            shared = 0
            while shared < len(key) and shared < len(other) and key[shared] == other[shared]:
                shared += 1
            if shared >= 4 and (best is None or index < best):
                best = index
        return best

    indexed = [(group, index, rank_of(group["chain"])) for index, group in enumerate(groups)]
    indexed.sort(
        key=lambda item: (
            item[2] if item[2] is not None else math.inf,
            item[1],
        )
    )
    return [item[0] for item in indexed]


def _atlas_palette_for(groups: list[dict]) -> list[dict]:
    def note_from_sectors(sectors: list[str]) -> str:
        items = [str(item) for item in (sectors or []) if item]
        if not items:
            return "二级产业链"
        if len(items) <= 2:
            return "、".join(items)
        return f"{'、'.join(items[:2])} 等 {len(items)} 项"

    palette = []
    for index, group in enumerate(groups):
        note = note_from_sectors(group.get("sectors") or [])
        tertiary_sectors = group.get("tertiarySectors") or []
        sector_parents = group.get("sectorParents") or {}
        tertiary = (
            {"tertiarySectors": tertiary_sectors, "sectorParents": sector_parents}
            if tertiary_sectors
            else {}
        )
        code = str(index + 1).zfill(2)
        side = "top" if index % 2 == 0 else "bottom"
        palette.append({
            "id": f"upload-{index + 1}",
            "label": group["chain"],
            "legendLabel": group["chain"],
            "aliases": [group["chain"]],
            "code": code,
            "color": PALETTE_COLORS[index % len(PALETTE_COLORS)],
            "side": side,
            "note": note,
            "sectors": group.get("sectors") or [],
            **tertiary,
            "atlas": {
                "code": code,
                "side": side,
                "note": note,
                "sectors": group.get("sectors") or [],
                **tertiary,
            },
        })
    return palette


def build_payload(
    companies: list[dict],
    relations: list[dict],
    industry_label: str,
    file_names: list[str],
    capital_events: list[dict],
    project_events: list[dict],
    bidding_events: list[dict],
    bond_events: list[dict],
    marketing_records: list[dict],
    chain_order: list[str],
    chain_sectors: dict,
    chain_tertiary: dict,
    inclusive_limits: list[dict],
    tech_ratings: list[dict],
) -> dict:
    group_map: dict[str, dict] = {}
    for company in companies:
        chain = company.get("chain")
        bucket = group_map.get(chain)
        if bucket is None:
            bucket = {"sectors": set(), "tertiary": set(), "parents": {}}
            group_map[chain] = bucket
        for entry in company.get("classifications") or []:
            secondary = entry.get("secondary") or (
                (company.get("level2") or [""])[0] if entry.get("tertiary") else entry.get("sector")
            ) or ""
            if secondary:
                bucket["sectors"].add(secondary)
            tertiary = entry.get("tertiary")
            if tertiary:
                bucket["tertiary"].add(tertiary)
                if secondary:
                    bucket["parents"][tertiary] = secondary

    groups: list[dict] = []
    for chain, bucket in group_map.items():
        tertiary_order = _skeleton_tertiary_for(chain, chain_tertiary)
        skeleton_groups = _skeleton_tertiary_groups_for(chain, chain_tertiary)
        tertiary_sectors = _order_sectors_by_skeleton(sorted(bucket["tertiary"]), tertiary_order)
        for item in tertiary_sectors:
            if item in bucket["parents"]:
                continue
            parent = next(
                (
                    label
                    for label, values in skeleton_groups.items()
                    if any(_sector_similarity(value, item) >= 0.9 for value in (values or []))
                ),
                None,
            )
            if parent:
                bucket["parents"][item] = parent
        groups.append({
            "chain": chain,
            "sectors": _order_sectors_by_skeleton(
                sorted(bucket["sectors"]), _skeleton_sectors_for(chain, chain_sectors)
            ),
            "tertiarySectors": tertiary_sectors,
            "sectorParents": dict(bucket["parents"]),
        })
    groups = _order_groups_by_chain_order(groups, chain_order)

    if groups:
        level_groups = groups
    else:
        level_groups = []
        for label in chain_order or []:
            if not label:
                continue
            skeleton_groups = _skeleton_tertiary_groups_for(label, chain_tertiary)
            level_groups.append({
                "chain": label,
                "sectors": _skeleton_sectors_for(label, chain_sectors),
                "tertiarySectors": _skeleton_tertiary_for(label, chain_tertiary),
                "sectorParents": {
                    item: parent
                    for parent, items in skeleton_groups.items()
                    for item in (items or [])
                },
            })

    listed = sum(1 for company in companies if "上市企业" in (company.get("tags") or []))
    qualification_counts = {
        key: sum(1 for company in companies if (company.get("qualifications") or {}).get(key))
        for key, _ in QUALIFICATION_TAGS
    }
    qualified_company_count = sum(
        1
        for company in companies
        if any((company.get("qualifications") or {}).get(key) for key, _ in QUALIFICATION_TAGS)
    )
    names = "、".join(name for name in file_names if name)
    supply_relations = [relation for relation in relations if relation.get("relationType") in SUPPLY_RELATION_TYPES]

    attach_tech_credit(companies, inclusive_limits, tech_ratings)
    attach_events(companies, capital_events, "capitalEvents", "acceptedAt")
    attach_events(companies, project_events, "projectEvents", "startedAt")
    attach_events(companies, bidding_events, "biddingEvents", "date")
    attach_events(companies, bond_events, "bondEvents", "acceptedAt")
    attach_marketing_states(companies, marketing_records)

    counts = {
        "totalCompanies": len(companies),
        "listed": listed,
        "ordinary": len(companies) - listed,
        "relationCount": len(supply_relations),
        "mapped": sum(1 for company in companies if company.get("location")),
        "capitalEventCount": len(capital_events),
        "capitalCompanyCount": len({event.get("name") for event in capital_events}),
        "projectEventCount": len(project_events),
        "projectCompanyCount": len({event.get("name") for event in project_events}),
        "biddingEventCount": len(bidding_events),
        "biddingCompanyCount": sum(1 for company in companies if company.get("biddingEvents")),
        "marketingRecordCount": len(marketing_records),
        "marketingCompanyCount": sum(1 for company in companies if company.get("marketing")),
        "bondEventCount": len(bond_events),
        "bondCompanyCount": sum(1 for company in companies if company.get("bondEvents")),
        "techRatingCount": len(tech_ratings),
        "techRatingCompanyCount": sum(
            1
            for company in companies
            if company.get("techRating") or company.get("techRatingScore") is not None
        ),
        "inclusiveLimitCount": len(inclusive_limits),
        "inclusiveLimitCompanyCount": sum(
            1 for company in companies if company.get("inclusiveLimit") is not None
        ),
        "corporateLimitCompanyCount": sum(
            1 for company in companies if company.get("corporateLimit") is not None
        ),
        "qualificationCounts": qualification_counts,
        "qualifiedCompanyCount": qualified_company_count,
    }

    data: dict[str, Any] = {
        "schemaVersion": 3,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "industry": industry_label,
        "industryCode": industry_group_for(industry_label),
        "source": f"管理员上传 Excel{'：' + names if names else ''}",
        "stats": {"total": len(companies), "listed": listed},
        "counts": counts,
        "levels": [
            {
                "id": f"upload-level-{index + 1}",
                "label": group["chain"],
                "count": sum(1 for company in companies if company.get("chain") == group["chain"]),
            }
            for index, group in enumerate(level_groups)
        ],
        "chainOrder": chain_order,
        "chainSectors": chain_sectors,
        "positions": [],
        "companies": companies,
        "relations": relations,
        "capitalEvents": capital_events,
        "projectEvents": project_events,
        "biddingEvents": bidding_events,
        "bondEvents": bond_events,
        "marketingRecords": marketing_records,
        "inclusiveLimits": inclusive_limits,
        "techRatings": tech_ratings,
        "atlasPalette": _atlas_palette_for(level_groups),
        "warnings": [f"数据源由管理员上传 Excel 覆盖：{names or '未命名文件'}"],
    }
    if chain_tertiary:
        data["chainTertiary"] = chain_tertiary
    return data


# ---------------------------------------------------------------------------
# 顶层解析入口
# ---------------------------------------------------------------------------


def parse_atlas_zip(data: bytes, industry: str = "集成电路") -> dict:
    """解析产业图谱 11 表 ZIP，返回 {"data": ..., "details": ...}。

    解析失败抛出 ValueError（中文原因），调用方保证原有库数据不变。
    """
    try:
        package = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as failure:
        raise ValueError(f"压缩包已损坏：{failure}") from failure

    with package:
        matched, problems = validate_zip_tables(package)
        if problems:
            raise ValueError("；".join(problems))
        member_by_key = {key: package.read(name) for key, name in matched.items()}

    industry_label = industry_label_for(industry)
    companies: list[dict] = []
    company_names: set[str] = set()
    relations: list[dict] = []
    seen_relations: set[str] = set()
    chain_order: list[str] = []
    seen_chains: set[str] = set()
    sector_buckets: dict[str, dict] = {}
    chain_tertiary: dict[str, dict] = {}
    recognized: list[str] = []

    capital_events: list[dict] = []
    seen_capital: set[str] = set()
    project_events: list[dict] = []
    seen_project: set[str] = set()
    bidding_events: list[dict] = []
    seen_bidding: set[str] = set()
    bond_events: list[dict] = []
    seen_bond: set[str] = set()
    marketing_records: list[dict] = []
    seen_marketing: set[str] = set()
    inclusive_limits: list[dict] = []
    seen_limits: set[str] = set()
    tech_ratings: list[dict] = []
    seen_ratings: set[str] = set()

    parts_by_kind: dict[str, list[str]] = {
        "companies": [], "relations": [], "capital": [], "projects": [], "bidding": [],
        "bonds": [], "marketing": [], "skeleton": [], "techRating": [], "inclusiveLimit": [],
    }
    kind_labels = {
        "companies": "企业信息表", "relations": "关系表", "capital": "资本市场波动表",
        "projects": "项目信息表", "bidding": "招投标信息表", "bonds": "债券信息表",
        "marketing": "企业营销信息表", "skeleton": "产业链骨架",
        "techRating": "科技型企业评级", "inclusiveLimit": "普惠授信额度",
    }

    # 逐个成员工作簿流式解析；先处理骨架与企业表，关系需要企业名单。
    order = ["skeleton", "companies", "marketing", "techRating", "inclusiveLimit",
             "capital", "projects", "bidding", "bonds", "relations"]
    member_names = {key: name.split("/")[-1] for key, name in matched.items()}

    for key in order:
        if key not in member_by_key:
            continue
        workbook = None
        try:
            workbook = _open_workbook_from_bytes(member_by_key[key])
            for ws in workbook.worksheets:
                sheet_name = ws.title
                rows_iter = _sheet_rows(ws)
                probe: list[list[str]] = []
                for row in rows_iter:
                    probe.append(row)
                    if len(probe) >= 12:
                        break
                if not probe:
                    continue
                header_index = find_header_row(probe, RELATION_SHEET_ALIASES)
                if header_index < 0:
                    continue
                header = probe[header_index]
                category = _classify_sheet(header)
                if not category:
                    continue
                # 重新从探测器之后继续迭代（避免把已读 12 行丢掉）；小表可直接拼接。
                def all_rows() -> Iterator[list[str]]:
                    yield from probe
                    yield from rows_iter

                parts_by_kind.setdefault(category, []).append(sheet_name)
                if category == "skeleton":
                    skeleton = parse_skeleton_rows(list(_collect_rows(all_rows(), limit=None)))
                    for label in skeleton["chainOrder"]:
                        ck = chain_key(label)
                        if not ck or ck in seen_chains:
                            continue
                        seen_chains.add(ck)
                        chain_order.append(label)
                    for chain, sectors in skeleton["chainSectors"].items():
                        ck = chain_key(chain)
                        if not ck:
                            continue
                        bucket = sector_buckets.get(ck)
                        if bucket is None:
                            bucket = {"chain": chain, "sectors": [], "seen": set()}
                            sector_buckets[ck] = bucket
                        for sector in sectors or []:
                            sk = chain_key(sector)
                            if not sk or sk in bucket["seen"]:
                                continue
                            bucket["seen"].add(sk)
                            bucket["sectors"].append(sector)
                    merge_chain_tertiary(chain_tertiary, skeleton["chainTertiary"])
                elif category == "companies":
                    for company in parse_company_rows(all_rows(), industry_label):
                        if company["name"] in company_names:
                            continue
                        company_names.add(company["name"])
                        companies.append(company)
                elif category == "relations":
                    for relation in parse_relation_rows(all_rows(), sheet_name):
                        key_txt = f"{relation['from']}::{relation['to']}::{relation['relationType']}"
                        if key_txt in seen_relations:
                            continue
                        seen_relations.add(key_txt)
                        relations.append(relation)
                elif category == "marketing":
                    for record in parse_marketing_rows(all_rows(), sheet_name):
                        rkey = marketing_record_key(record)
                        if not rkey or rkey in seen_marketing:
                            continue
                        seen_marketing.add(rkey)
                        marketing_records.append(record)
                elif category == "techRating":
                    for record in parse_tech_rating_rows(all_rows(), sheet_name):
                        rkey = tech_credit_key(record)
                        if not rkey or rkey in seen_ratings:
                            continue
                        seen_ratings.add(rkey)
                        tech_ratings.append(record)
                elif category == "inclusiveLimit":
                    for record in parse_inclusive_limit_rows(all_rows(), sheet_name):
                        rkey = tech_credit_key(record)
                        if not rkey or rkey in seen_limits:
                            continue
                        seen_limits.add(rkey)
                        inclusive_limits.append(record)
                elif category == "capital":
                    for event in parse_capital_rows(all_rows(), sheet_name):
                        ekey = "::".join(
                            str(event.get(k) or "").strip()
                            for k in ("name", "type", "acceptedAt", "amount")
                        )
                        if ekey in seen_capital:
                            continue
                        seen_capital.add(ekey)
                        capital_events.append(event)
                elif category == "projects":
                    for event in parse_project_rows(all_rows(), sheet_name):
                        ekey = "::".join(
                            str(event.get(k) or "").strip()
                            for k in ("name", "projectName", "startedAt", "type")
                        )
                        if ekey in seen_project:
                            continue
                        seen_project.add(ekey)
                        project_events.append(event)
                elif category == "bidding":
                    for event in parse_bid_rows(all_rows(), sheet_name):
                        ekey = "::".join(
                            str(event.get(k) or "").strip()
                            for k in ("name", "role", "projectName", "date", "title")
                        )
                        if ekey in seen_bidding:
                            continue
                        seen_bidding.add(ekey)
                        bidding_events.append(event)
                elif category == "bonds":
                    for event in parse_bond_rows(all_rows(), sheet_name):
                        ekey = "::".join(
                            str(event.get(k) or "").strip()
                            for k in ("name", "title", "acceptedAt")
                        )
                        if ekey in seen_bond:
                            continue
                        seen_bond.add(ekey)
                        bond_events.append(event)
        finally:
            if workbook is not None:
                try:
                    workbook.close()
                except Exception:  # noqa: BLE001
                    pass

    # 用实际文件-分类映射生成识别说明
    recognized = []
    for key in ["skeleton", "marketing", "bidding", "bonds", "techRating",
                "inclusiveLimit", "projects", "capital", "relations", "companies"]:
        if key not in member_by_key:
            continue
        label = kind_labels.get(key, key)
        recognized.append(f"{member_names.get(key, key)}（{label} 1 张）")

    if not companies:
        raise ValueError("未从上传文件中找到含「企业名称 + 主要环节」的企业信息表")

    # 关系表：重新编号（与前端 merge 后一致）
    for index, relation in enumerate(relations, start=1):
        relation["id"] = f"xl-rel-{index}"

    chain_sectors = {
        bucket["chain"]: bucket["sectors"]
        for bucket in sector_buckets.values()
        if bucket["sectors"]
    }

    data_dict = build_payload(
        companies,
        relations,
        industry_label,
        recognized,
        capital_events,
        project_events,
        bidding_events,
        bond_events,
        marketing_records,
        chain_order,
        chain_sectors,
        chain_tertiary,
        inclusive_limits,
        tech_ratings,
    )
    attach_top_shareholders(data_dict["companies"], relations)
    details = build_company_detail_map(data_dict["companies"])
    return {"data": data_dict, "details": details}


def _collect_rows(rows: Iterator[list[str]], limit: int | None = None) -> Iterator[list[str]]:
    for index, row in enumerate(rows):
        if limit is not None and index >= limit:
            break
        yield row


def payload_summary(payload: dict) -> dict:
    """返回给前端的导入结果摘要。"""
    data = payload.get("data") if isinstance(payload, dict) else {}
    if not isinstance(data, dict):
        data = {}
    return {
        "companyCount": len(data.get("companies") or []),
        "relationCount": len(data.get("relations") or []),
        "capitalCount": len(data.get("capitalEvents") or []),
        "projectCount": len(data.get("projectEvents") or []),
        "biddingCount": len(data.get("biddingEvents") or []),
        "bondCount": len(data.get("bondEvents") or []),
        "marketingCount": len(data.get("marketingRecords") or []),
        "inclusiveLimitCount": len(data.get("inclusiveLimits") or []),
        "techRatingCount": len(data.get("techRatings") or []),
    }
