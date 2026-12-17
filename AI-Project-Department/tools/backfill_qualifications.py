"""把企业信息表里的 7 个资质列补进已上传文件的解析结果（一次性回填脚本）。

背景：企业信息表的 7 个「（是/否）」资质列（高新技术 / 科技型中小 /
专精特新小巨人 / 专精特新中小 / 国家技术创新示范 / 国家级制造业单项冠军 /
创新型中小）是后加的解析口径，加列之前上传的表已经落库，payload 里没有
company.qualifications。重新上传一次即可修复，但为了不打断已入库数据，
这个脚本按「统一社会信用代码 → 企业名称」回填，口径与前端
atlasDataSource.js 的 parseQualifications 保持一致。

用法：
  python tools/backfill_qualifications.py            # 处理所有企业信息表
  python tools/backfill_qualifications.py --file-id 14
  python tools/backfill_qualifications.py --dry-run
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "agent" / "data" / "atlas.db"
sys.path.insert(0, str(ROOT / "agent"))

from compat import safe_unlink  # noqa: E402

# 与前端 shared/qualifications.js 的 aliases 一一对应（按顺序优先）。
QUALIFICATION_COLUMNS = {
    "highTech": ["高新技术企业（是/否）", "高新技术企业", "高新技术"],
    "techSme": ["科技型中小企业（是/否）", "科技型中小企业", "科技型中小"],
    "littleGiant": [
        "专精特新小巨人企业（是/否）",
        "专精特新小巨人企业",
        "专精特新小巨人",
        "小巨人企业",
        "小巨人（是/否）",
        "小巨人",
    ],
    "srdiSme": ["专精特新中小企业（是/否）", "专精特新中小企业", "专精特新中小"],
    "techInnovationDemo": [
        "国家技术创新示范企业（是/否）",
        "国家技术创新示范企业",
        "技术创新示范企业",
        "技术创新示范",
    ],
    "manufacturingChampion": [
        "国家级制造业单项冠军企业（是/否）",
        "国家级制造业单项冠军企业",
        "国家级制造业单项冠军",
        "制造业单项冠军",
    ],
    "innovativeSme": ["创新型中小企业（是/否）", "创新型中小企业", "创新型中小"],
}

NAME_ALIASES = ["企业名称", "公司名称", "工商全称", "客户名称", "企业", "公司"]
CODE_ALIASES = ["统一社会信用代码", "信用代码", "统一社会信用代码证"]

TRUE_VALUES = {"是", "有", "√", "✓", "true", "yes", "y", "1", "符合", "已认定", "认定"}
FALSE_PREFIXES = ("否", "无", "未", "不", "非", "没有", "no", "n", "false", "0")
_PUNCT = re.compile(r"[（）()\s·.。、“”‘’：:_\n\r]")


def normalize(value) -> str:
    return _PUNCT.sub("", str(value or "")).lower()


def is_yes(value) -> bool:
    key = normalize(value)
    if not key:
        return False
    if key in TRUE_VALUES:
        return True
    if any(key == prefix or key.startswith(prefix) for prefix in FALSE_PREFIXES):
        return False
    return "是" in key or "有" in key


def pick_column(header: list, aliases: list[str]) -> int | None:
    keys = [normalize(alias) for alias in aliases if normalize(alias)]
    cells = [normalize(cell) for cell in header]
    for key in keys:
        if key in cells:
            return cells.index(key)
    # 表头后缀差异（如多打一个括号）按「列名以别名开头」兜底，长别名优先。
    for key in sorted(keys, key=len, reverse=True):
        for index, cell in enumerate(cells):
            if cell.startswith(key):
                return index
    return None


def pick_first(header: list, aliases: list[str]) -> int | None:
    cells = [normalize(cell) for cell in header]
    for alias in aliases:
        key = normalize(alias)
        if key in cells:
            return cells.index(key)
    return None


def read_excel_qualifications(content: bytes):
    """返回 (by_code, by_name, column_keys)。"""
    path = ROOT / "outputs" / "_backfill_company.xlsx"
    path.write_bytes(content)
    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    by_code: dict[str, dict] = {}
    by_name: dict[str, dict] = {}
    column_keys: list[str] = []
    all_aliases = {
        normalize(alias) for aliases in QUALIFICATION_COLUMNS.values() for alias in aliases
    }
    # 表头探测用的关键字：资质列 + 企业名称列。
    header_keys = all_aliases | {normalize(alias) for alias in NAME_ALIASES}
    try:
        for sheet in workbook.worksheets:
            rows = [list(row) for row in sheet.iter_rows(values_only=True)]
            header = None
            header_index = -1
            for index, row in enumerate(rows[:12]):
                cells = [str(cell) if cell is not None else "" for cell in row]
                if sum(1 for cell in cells if normalize(cell) in header_keys) >= 2:
                    header = cells
                    header_index = index
                    break
            if header is None:
                continue
            qual_columns = {}
            for key, aliases in QUALIFICATION_COLUMNS.items():
                index = pick_column(header, aliases)
                if index is not None:
                    qual_columns[key] = index
            if not qual_columns:
                continue
            column_keys = list(qual_columns)
            name_index = pick_first(header, NAME_ALIASES)
            code_index = pick_first(header, CODE_ALIASES)
            if name_index is None:
                continue
            for row in rows[header_index + 1 :]:
                if not row:
                    continue
                name = str(row[name_index] or "").strip() if name_index < len(row) else ""
                if not name:
                    continue
                quals = {
                    key: True
                    for key, index in qual_columns.items()
                    if index < len(row) and is_yes(row[index])
                }
                if not quals:
                    continue
                code = ""
                if code_index is not None and code_index < len(row):
                    code = str(row[code_index] or "").strip()
                if code and code not in by_code:
                    by_code[code] = quals
                by_name.setdefault(name, quals)
    finally:
        workbook.close()
        safe_unlink(path)
    return by_code, by_name, column_keys


def backfill(db_path: Path, file_ids: list[int] | None, dry_run: bool) -> None:
    connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    query = "SELECT id, file_name, payload_json, content FROM atlas_files"
    params: tuple = ()
    if file_ids:
        query += " WHERE id IN (%s)" % ",".join("?" for _ in file_ids)
        params = tuple(file_ids)
    rows = connection.execute(query + " ORDER BY id", params).fetchall()
    for row in rows:
        payload = json.loads(row["payload_json"] or "{}")
        companies = (payload.get("data") or {}).get("companies") or []
        if not companies or not row["content"]:
            print(f"[skip] #{row['id']} {row['file_name']}：无企业数据或原件缺失")
            continue
        by_code, by_name, column_keys = read_excel_qualifications(bytes(row["content"]))
        if not column_keys:
            print(f"[skip] #{row['id']} {row['file_name']}：表里没有资质列")
            continue
        hit_by_code = hit_by_name = 0
        counts = {key: 0 for key in QUALIFICATION_COLUMNS}
        qualified = 0
        for company in companies:
            code = str(company.get("creditCode") or "").strip()
            name = str(company.get("name") or "").strip()
            quals = by_code.get(code) if code else None
            if quals:
                hit_by_code += 1
            else:
                quals = by_name.get(name)
                if quals:
                    hit_by_name += 1
            if quals:
                company["qualifications"] = dict(quals)
                qualified += 1
                for key in quals:
                    counts[key] += 1
        data = payload.get("data") or {}
        data_counts = data.get("counts") or {}
        data_counts["qualificationCounts"] = counts
        data_counts["qualifiedCompanyCount"] = qualified
        data["counts"] = data_counts
        payload["data"] = data
        print(
            f"[ok] #{row['id']} {row['file_name']}：{len(companies)} 家企业，"
            f"信用代码命中 {hit_by_code}、名称兜底 {hit_by_name}，有资质 {qualified}"
        )
        print("     " + "、".join(f"{key}={value}" for key, value in counts.items()))
        if not dry_run:
            connection.execute(
                "UPDATE atlas_files SET payload_json=? WHERE id=?",
                (json.dumps(payload, ensure_ascii=False), row["id"]),
            )
    if dry_run:
        print("dry-run：未写入数据库")
    else:
        connection.commit()
        print("已写回数据库（重启后端服务后生效）")
    connection.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="回填企业资质列到已上传的企业信息表解析结果")
    parser.add_argument("--db", default=str(DB_PATH), help="SQLite 库路径")
    parser.add_argument("--file-id", type=int, action="append", help="只处理指定文件 id（可重复）")
    parser.add_argument("--dry-run", action="store_true", help="只打印统计，不写库")
    args = parser.parse_args(argv)
    backfill(Path(args.db), args.file_id, args.dry_run)
    return 0


if __name__ == "__main__":
    sys.exit(main())
