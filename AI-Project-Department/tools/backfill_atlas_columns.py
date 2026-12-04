"""按原始 Excel 回填历史入库 payload 里漏解析的分层 / 上市字段。

背景：不同行业的企业信息表列名不统一。算力行业的分层列叫「客户分层」（值仍是
头部 / 腰部 / 尾部），上市列叫「上市标识」；早期前端解析只认「分层」「上市」，
这两列整列被跳过，产业图谱就显示「头部 0，中部 0，尾部 0」，上市企业数也是 0。

前端的列别名已经补全（frontend/src/features/admin/atlasDataSource.js 的
COLUMN_ALIASES），重新上传不会再出问题。这个脚本负责把已经入库的 payload 按原件回填，
省掉重新上传大表。

用法：
  python tools/backfill_atlas_columns.py                 # 干跑，只报告会改什么
  python tools/backfill_atlas_columns.py --write         # 实际写回数据库
  python tools/backfill_atlas_columns.py --write --file-id 16
"""

from __future__ import annotations

import argparse
import io
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "agent" / "data" / "atlas.db"

# 与前端 normalizeCell 同一套字符清洗：括号、空白、标点、下划线全部去掉再小写。
STRIP_CHARS = "（）() \t\n\r\u3000·.。、“”‘’：:_"
DROP_TABLE = str.maketrans("", "", STRIP_CHARS)

TIER_ALIASES = [
    ("leader", ("头部", "龙头", "龙一", "头部企业", "龙头企业")),
    ("core", ("骨干", "腰部", "中部", "核心", "骨干企业", "腰部企业", "中部企业")),
    ("tail", ("长尾", "尾部", "长尾企业", "尾部企业")),
]
TIER_COLUMNS = ("分层", "客户分层", "企业分层", "分层结果", "企业分档", "客户分档", "梯队", "层次", "企业层次")

LISTED_COLUMNS = ("上市", "上市标识", "是否上市", "上市状态", "上市与否", "企业性质")
LISTED_TRUE = {"上市", "是", "yes", "y", "true", "1", "a股", "上市公司", "已上市"}
LISTED_FALSE_PREFIXES = ("否", "未上市", "非上市", "不上市", "无", "no", "n", "false", "0", "未挂牌")
LISTED_TRUE_HINTS = ("上市", "a股", "h股", "港股", "美股", "科创板", "创业板", "北交所", "主板", "中小板")


def normalize(value) -> str:
    return str(value or "").translate(DROP_TABLE).lower()


def parse_tier(raw) -> str:
    key = normalize(raw)
    if not key:
        return ""
    for tier, aliases in TIER_ALIASES:
        if any(key.startswith(normalize(alias)) for alias in aliases):
            return tier
    return ""


def parse_listed(raw) -> bool:
    key = normalize(raw)
    if not key:
        return False
    if key in LISTED_TRUE:
        return True
    if any(key.startswith(prefix) for prefix in LISTED_FALSE_PREFIXES):
        return False
    return any(word in key for word in LISTED_TRUE_HINTS)


def find_column(header, names):
    for name in names:
        target = normalize(name)
        for index, cell in enumerate(header):
            if normalize(cell) == target:
                return index
    return None


def read_sheet_rows(content: bytes):
    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    sheet = workbook[workbook.sheetnames[0]]
    rows = sheet.iter_rows(values_only=True)
    header = None
    for _ in range(12):
        candidate = next(rows, None)
        if candidate is None:
            break
        cells = list(candidate)
        if find_column(cells, ("企业名称", "公司名称")) is not None:
            header = cells
            break
    if header is None:
        raise ValueError("前 12 行没找到「企业名称」表头")
    return header, list(rows)


def backfill_file(conn, row, write: bool):
    file_id, file_name, file_kind = row["id"], row["file_name"], row["file_kind"]
    payload = json.loads(row["payload_json"] or "{}")
    data = payload.get("data") or {}
    companies = data.get("companies") or []
    if not companies:
        return None

    header, rows = read_sheet_rows(row["content"])
    name_idx = find_column(header, ("企业名称", "公司名称"))
    code_idx = find_column(header, ("统一社会信用代码", "信用代码"))
    tier_idx = find_column(header, TIER_COLUMNS)
    listed_idx = find_column(header, LISTED_COLUMNS)

    by_code, by_name = {}, {}
    for cells in rows:
        if cells is None:
            continue
        name = str(cells[name_idx] or "").strip() if name_idx is not None else ""
        code = str(cells[code_idx] or "").strip().upper() if code_idx is not None else ""
        record = {
            "tier": parse_tier(cells[tier_idx]) if tier_idx is not None else "",
            "listed": parse_listed(cells[listed_idx]) if listed_idx is not None else False,
            "has_listed": listed_idx is not None,
        }
        if code:
            by_code[code] = record
        if name:
            by_name[name] = record

    tier_filled = 0
    listed_changed = 0
    for company in companies:
        code = str(company.get("creditCode") or "").strip().upper()
        record = by_code.get(code) or by_name.get(str(company.get("name") or "").strip())
        if not record:
            continue
        tier = record["tier"]
        if tier and company.get("tier") != tier:
            company["tier"] = tier
            tier_filled += 1
        if record["has_listed"]:
            listed = record["listed"]
            want_type = "listed" if listed else "ordinary"
            tags = [tag for tag in (company.get("tags") or []) if tag != "上市企业"]
            if listed:
                tags.append("上市企业")
            if company.get("companyType") != want_type or tags != (company.get("tags") or []):
                company["companyType"] = want_type
                company["tags"] = tags
                listed_changed += 1

    counts = data.get("counts") or {}
    listed_total = sum(1 for c in companies if c.get("companyType") == "listed")
    counts["listed"] = listed_total
    counts["ordinary"] = len(companies) - listed_total
    data["counts"] = counts
    payload["data"] = data

    if write and (tier_filled or listed_changed):
        conn.execute(
            "UPDATE atlas_files SET payload_json=? WHERE id=?",
            (json.dumps(payload, ensure_ascii=False), file_id),
        )

    tier_dist = {}
    for c in companies:
        tier_dist[c.get("tier") or "(空)"] = tier_dist.get(c.get("tier") or "(空)", 0) + 1
    return {
        "file_id": file_id,
        "file": file_name,
        "kind": file_kind,
        "companies": len(companies),
        "tier_column": header[tier_idx] if tier_idx is not None else None,
        "listed_column": header[listed_idx] if listed_idx is not None else None,
        "tier_filled": tier_filled,
        "listed_changed": listed_changed,
        "tier_dist": tier_dist,
        "listed_total": listed_total,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="回填企业信息表 payload 里缺失的分层 / 上市字段")
    parser.add_argument("--db", default=str(DB_PATH), help="atlas.db 路径")
    parser.add_argument("--file-id", type=int, default=None, help="只处理某个上传文件 id")
    parser.add_argument("--write", action="store_true", help="实际写回数据库（默认干跑）")
    args = parser.parse_args()

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    sql = "SELECT id, file_name, file_kind, content, payload_json FROM atlas_files WHERE file_kind='企业信息表'"
    params = ()
    if args.file_id is not None:
        sql += " AND id=?"
        params = (args.file_id,)
    rows = list(conn.execute(sql, params))
    if not rows:
        print("没有找到企业信息表记录")
        return 1

    for row in rows:
        try:
            result = backfill_file(conn, row, args.write)
        except Exception as error:  # noqa: BLE001 - 单份文件失败不影响其他文件
            print(f"[跳过] {row['file_name']}: {type(error).__name__}: {error}")
            continue
        if not result:
            continue
        print(
            f"[{result['file_id']}] {result['file']} · {result['companies']} 家 · "
            f"分层列={result['tier_column']} · 上市列={result['listed_column']} · "
            f"补分层 {result['tier_filled']} 家 · 改上市 {result['listed_changed']} 家 · "
            f"上市合计 {result['listed_total']} 家"
        )
        print(f"    分层分布：{result['tier_dist']}")

    if args.write:
        conn.commit()
        print("已写回数据库。")
    else:
        print("干跑结束，加 --write 才会写回。")
    conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
