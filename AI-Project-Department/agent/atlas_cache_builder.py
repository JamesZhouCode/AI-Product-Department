"""独立子进程：把某产业组的上传数据构建成 gzip 压缩的合并 JSON。

用法：
  python agent/atlas_cache_builder.py <db_path> <industry_group> <trim:0|1>

输出（stdout）：
  第一行是原始 JSON 字节数（十进制，0 表示该产业组没有上传数据），
  其后是 gzip 压缩后的 JSON 字节。

为什么单独开进程：读几十 MB 的 payload、json.loads、合并关系表、json.dumps、
gzip 全是 CPU 密集且长时间持有 CPython GIL 的操作，放在主服务线程里会卡住
所有并发用户的请求（前端首屏、health 等）。子进程跑在另一个核上，主进程
只等结果，不占 GIL。
"""

from __future__ import annotations

import gzip
import json
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from atlas_store import AtlasStore, normalize_group  # noqa: E402


def main(argv):
    if len(argv) < 4:
        print("usage: atlas_cache_builder.py <db_path> <industry_group> <trim:0|1>", file=sys.stderr)
        return 2
    db_path, industry, trim_flag = argv[1], argv[2], argv[3]
    group = normalize_group(industry)
    trim = trim_flag in ("1", "true", "yes")
    store = AtlasStore(db_path)
    try:
        merged = store.read_merged(group, trim=trim)
    finally:
        store.close()
    out = sys.stdout.buffer
    if not merged:
        out.write(b"0\n")
        out.flush()
        return 0
    raw = json.dumps(merged, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    del merged
    packed = gzip.compress(raw, 6)
    out.write(f"{len(raw)}\n".encode("ascii"))
    out.write(packed)
    out.flush()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception:  # noqa: BLE001
        traceback.print_exc()
        sys.exit(1)
