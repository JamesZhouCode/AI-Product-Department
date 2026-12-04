"""把企业信息表里的 7 项资质导出成前端静态索引。

背景：地图拓客的「公司资质」下拉依赖 company.qualifications，而这份数据只存在于
后端合并数据（/api/atlas/data）里。一旦后端不可用 / 首屏 26MB 数据超时，前端回退到
静态分片，静态分片没有资质字段，整组下拉就会因为「无数据」被隐藏。

这个脚本把已经入库的企业信息表里的资质导出成一份小索引
（frontend/public/data/company-qualification-index.json），前端在没有
qualifications 字段时按「统一社会信用代码 → 企业名称」兜底补齐，保证筛选入口不丢。

用法：
  python tools/build_qualification_index.py
  python tools/build_qualification_index.py --check     # 只校验产物是否最新
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "agent" / "data" / "atlas.db"
OUT_PATH = ROOT / "frontend" / "public" / "data" / "company-qualification-index.json"

# 与前端 shared/qualifications.js 的 key 顺序一致，保证产物可读、可 diff。
QUALIFICATION_KEYS = [
    "highTech",
    "techSme",
    "littleGiant",
    "srdiSme",
    "techInnovationDemo",
    "manufacturingChampion",
    "innovativeSme",
]


def build_index(db_path: Path) -> dict:
    connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    rows = connection.execute(
        "SELECT id, file_name, industry_group, payload_json FROM atlas_files "
        "WHERE file_kind = '企业信息表' ORDER BY id"
    ).fetchall()
    connection.close()

    by_code: dict[str, list[str]] = {}
    by_name: dict[str, list[str]] = {}
    sources: list[str] = []
    for row in rows:
        payload = json.loads(row["payload_json"] or "{}")
        companies = (payload.get("data") or {}).get("companies") or []
        hit = 0
        for company in companies:
            quals = company.get("qualifications") or {}
            keys = [key for key in QUALIFICATION_KEYS if quals.get(key)]
            if not keys:
                continue
            hit += 1
            code = str(company.get("creditCode") or "").strip()
            name = str(company.get("name") or "").strip()
            if code:
                by_code.setdefault(code, keys)
            if name:
                by_name.setdefault(name, keys)
        if hit:
            sources.append(f"#{row['id']} {row['file_name']}（{hit} 家）")

    return {
        "version": 1,
        "generatedAt": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "source": sources,
        "qualificationKeys": QUALIFICATION_KEYS,
        "byCode": by_code,
        "byName": by_name,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="导出企业资质静态索引（前端兜底用）")
    parser.add_argument("--db", default=str(DB_PATH), help="SQLite 库路径")
    parser.add_argument("--out", default=str(OUT_PATH), help="产物路径")
    parser.add_argument("--check", action="store_true", help="只比较产物是否需要更新")
    args = parser.parse_args(argv)

    index = build_index(Path(args.db))
    out_path = Path(args.out)
    text = json.dumps(index, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if args.check:
        current = out_path.read_text(encoding="utf-8") if out_path.exists() else ""
        current_body = json.dumps(json.loads(current), ensure_ascii=False, separators=(",", ":"), sort_keys=True) if current else ""
        # generatedAt 每次都会变，比较时剔除。
        same = current_body and {
            key: value for key, value in json.loads(current_body).items() if key != "generatedAt"
        } == {key: value for key, value in index.items() if key != "generatedAt"}
        print("索引已是最新" if same else "索引需要更新（python tools/build_qualification_index.py）")
        return 0 if same else 1

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(text + "\n", encoding="utf-8")
    print(
        f"已写出 {out_path.relative_to(ROOT)}："
        f"{len(index['byCode'])} 个信用代码 / {len(index['byName'])} 个名称，"
        f"{out_path.stat().st_size / 1024:.0f} KB"
    )
    for source in index["source"]:
        print(f"  来源 {source}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
