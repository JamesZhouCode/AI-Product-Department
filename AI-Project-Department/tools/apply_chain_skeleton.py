"""把已入库的「产业链骨架」Excel 解析成一级 / 二级环节顺序，回填到该文件的 payload。

背景：企业信息表里的环节顺序是「按行出现顺序」定的，同一个产业只要换了一份行序
不同的企业表，图谱与产业链地图的环节列就会跟着乱。产业链骨架表
（行业 / 序号 / 一级环节 / 二级环节）给出权威序号，前端上传时已能自动识别；
这个脚本用于处理「代码升级前就已经上传、payload 里还没有 chainOrder /
chainSectors」的历史文件，免去重传。

用法（在仓库根目录执行）：

    python tools/apply_chain_skeleton.py                # 干跑，只打印识别结果
    python tools/apply_chain_skeleton.py --write        # 落库
    python tools/apply_chain_skeleton.py --file-id 17 --write

落库后需重启数据服务（python agent/service.py）才会生效：合并结果有进程内缓存。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "agent" / "data" / "atlas.db"
sys.path.insert(0, str(ROOT / "agent"))

from atlas_store import (  # noqa: E402
    order_sectors_by_skeleton,
    skeleton_sectors_for,
)

INDUSTRY_ALIASES = ("行业", "产业", "产业链", "行业名称")
ORDER_ALIASES = ("序号", "顺序", "排序", "序", "编号")
CHAIN_ALIASES = ("一级环节", "产业链环节", "一级节点", "环节名称", "环节")
SECTOR_ALIASES = ("二级环节", "二级节点", "细分环节", "环节细分")


def normalize(value) -> str:
    return str(value or "").strip()


def pick_column(header: list, aliases: tuple) -> int | None:
    """按别名书写顺序挑列（与企业表口径一致：先认最具体的列名）。"""
    normalized = [normalize(cell) for cell in header]
    for alias in aliases:
        if alias in normalized:
            return normalized.index(alias)
    return None


def read_skeleton(blob: bytes) -> tuple[list, dict]:
    """读骨架表 → 一级环节顺序 + 每个一级环节下的二级环节顺序。"""
    import openpyxl
    from io import BytesIO

    workbook = openpyxl.load_workbook(BytesIO(blob), read_only=True, data_only=True)
    labels: list = []
    sectors_by_chain: dict = {}
    for sheet in workbook.worksheets:
        rows = sheet.iter_rows(values_only=True)
        header = None
        for row in rows:
            cells = [normalize(cell) for cell in row]
            if any(alias in cells for alias in CHAIN_ALIASES):
                header = cells
                break
        if not header:
            continue
        chain_index = pick_column(header, CHAIN_ALIASES)
        order_index = pick_column(header, ORDER_ALIASES)
        sector_index = pick_column(header, SECTOR_ALIASES)
        if chain_index is None:
            continue
        entries = []
        for index, row in enumerate(rows):
            label = normalize(row[chain_index] if chain_index < len(row) else "")
            if not label:
                continue
            sector = (
                normalize(row[sector_index] if sector_index < len(row) else "")
                if sector_index is not None
                else ""
            )
            raw = row[order_index] if order_index is not None and order_index < len(row) else None
            try:
                order = float(str(raw).strip())
            except (TypeError, ValueError):
                order = float("inf")
            entries.append((order, index, label, sector))
        entries.sort(key=lambda item: (item[0], item[1]))
        seen = set()
        for _, _, label, sector in entries:
            if label not in seen:
                seen.add(label)
                labels.append(label)
            if not sector:
                continue
            bucket = sectors_by_chain.setdefault(label, [])
            if sector not in bucket:
                bucket.append(sector)
    return labels, sectors_by_chain


def main() -> int:
    parser = argparse.ArgumentParser(description="回填产业链骨架的一级环节顺序")
    parser.add_argument("--file-id", type=int, default=0, help="指定文件 id（默认自动找骨架表）")
    parser.add_argument("--write", action="store_true", help="写入数据库（默认只干跑）")
    args = parser.parse_args()

    if not DB_PATH.exists():
        print(f"找不到数据库：{DB_PATH}")
        return 1

    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    if args.file_id:
        rows = connection.execute(
            "SELECT id, industry_group, file_name, file_kind, payload_json, content"
            " FROM atlas_files WHERE id=?", (args.file_id,)
        ).fetchall()
    else:
        rows = connection.execute(
            "SELECT id, industry_group, file_name, file_kind, payload_json, content"
            " FROM atlas_files ORDER BY id"
        ).fetchall()
        rows = [
            row
            for row in rows
            if "骨架" in (row["file_name"] or "") or "骨架" in (row["file_kind"] or "")
        ]
    if not rows:
        print("没有找到产业链骨架文件（文件名或类型含「骨架」）。")
        return 1

    for row in rows:
        labels, sectors_by_chain = read_skeleton(row["content"] or b"")
        if not labels:
            print(f"[跳过] id={row['id']} {row['file_name']}：表里没有「一级环节」列")
            continue
        payload = json.loads(row["payload_json"] or "{}")
        data = payload.setdefault("data", {})
        before = data.get("chainOrder") or []
        print(f"[{'写入' if args.write else '干跑'}] id={row['id']} {row['file_name']}")
        print(f"  序号顺序：{' → '.join(labels)}")
        if before:
            print(f"  原 chainOrder：{' → '.join(before)}")
        for chain, sectors in sectors_by_chain.items():
            print(f"    {chain}：{' → '.join(sectors)}")
        if not args.write:
            continue
        data["chainOrder"] = labels
        data["chainSectors"] = sectors_by_chain
        # 骨架表自身的调色板也补上二级环节，只上传骨架表时图谱也能展开。
        for group in data.get("atlasPalette") or []:
            sectors = skeleton_sectors_for(group.get("label"), sectors_by_chain)
            if not sectors:
                continue
            group["sectors"] = order_sectors_by_skeleton(group.get("sectors") or [], sectors)
            atlas = group.get("atlas")
            if isinstance(atlas, dict):
                atlas["sectors"] = order_sectors_by_skeleton(
                    atlas.get("sectors") or [], sectors
                )
        connection.execute(
            "UPDATE atlas_files SET payload_json=?, file_kind=? WHERE id=?",
            (
                json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                "产业链骨架",
                row["id"],
            ),
        )
        connection.commit()
        print("  已写入（重启数据服务后生效）")

    connection.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
