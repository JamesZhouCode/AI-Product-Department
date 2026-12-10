#!/usr/bin/env python3
"""把在线 SQLite 库打成一致性快照（含 WAL 内容并顺带压缩空闲页）。

用法: python docker/make-data-snapshot.py <输出目录>
"""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parent.parent / "agent" / "data"
TARGETS = ["atlas.db", "finreport.db"]


def main() -> int:
    out_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "dist-docker/data")
    out_dir.mkdir(parents=True, exist_ok=True)
    for name in TARGETS:
        src = SRC_DIR / name
        if not src.exists():
            print(f"[skip] {src} 不存在")
            continue
        dst = out_dir / name
        if dst.exists():
            dst.unlink()
        # VACUUM INTO 读取一致性快照，WAL 里未合并的页也会一并写入。
        # 该语句需要 SQLite 3.27+，旧环境（如 3.24）降级为 Python 在线备份 API。
        con = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        try:
            if sqlite3.sqlite_version_info >= (3, 27, 0):
                con.execute("VACUUM INTO ?", (str(dst),))
            else:
                with sqlite3.connect(str(dst)) as out:
                    con.backup(out)
        finally:
            con.close()
        print(f"[ok] {name}: {src.stat().st_size / 2**20:.0f} MB -> {dst.stat().st_size / 2**20:.0f} MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
