"""把前端 policyNewData.js 导出的 139 条政策 + PDF 迁入 policy.db。

用法：
  python agent/migrate_policy.py              全量迁移（139 条 + 139 份 PDF）
  python agent/migrate_policy.py --limit 3    只迁前 3 条（小规模验证链路）

前置：先用 Node 导出 POLICIES 到 %TEMP%/policy_export.json：
  cd frontend && node -e "import('./src/features/policyNew/policyNewData.js').then(m=>require('fs').writeFileSync(process.env.TEMP+'/policy_export.json', JSON.stringify(m.POLICIES)))"
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from policy_store import PolicyStore  # noqa: E402

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
DB_PATH = os.environ.get("POLICY_DB") or str(BASE_DIR / "data" / "policy.db")
EXPORT_JSON = Path(os.environ.get("TEMP") or "/tmp") / "policy_export.json"
PDF_ROOT = PROJECT_ROOT / "frontend" / "public" / "policies"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=0, help="只迁前 N 条（验证用）")
    args = parser.parse_args()

    if not EXPORT_JSON.exists():
        print(f"找不到导出文件：{EXPORT_JSON}")
        print("请先按脚本头部说明用 Node 导出 POLICIES")
        return 2

    payloads = json.loads(EXPORT_JSON.read_text(encoding="utf-8"))
    if args.limit > 0:
        payloads = payloads[: args.limit]

    store = PolicyStore(DB_PATH)
    t0 = time.time()
    res = store.upsert_many(payloads)
    print(f"政策入库：{res}（耗时 {time.time()-t0:.2f}s）")

    # PDF 按 policy.pdf 的相对路径入库（同名去重，一份可对应多条）。
    seen = set()
    pdf_ok = pdf_missing = 0
    t1 = time.time()
    for p in payloads:
        rel = str(p.get("pdf") or "").strip()
        if not rel or rel in seen:
            continue
        seen.add(rel)
        path = PDF_ROOT / rel
        if not path.exists():
            print(f"  缺 PDF：{rel}")
            pdf_missing += 1
            continue
        store.put_pdf(rel.replace("\\", "/"), path.read_bytes())
        pdf_ok += 1
    print(f"PDF 入库：成功 {pdf_ok}，缺失 {pdf_missing}（耗时 {time.time()-t1:.2f}s）")
    print(f"库统计：{store.stats()}")
    print(f"库文件：{DB_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
