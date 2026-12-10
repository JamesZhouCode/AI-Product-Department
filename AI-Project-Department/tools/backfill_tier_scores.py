"""把三张企业信息表里的七维分数回填到后端 atlas.db（方案 A：以表格为准）。

页面此前忽略表里的「行业地位 / 市场份额 / ... / 总分」列，改用模型重算，导致
思源电气显示 63.4 而 Excel 是 81。本脚本把分数写进已入库企业的 tierScores，
解析层已同步支持新上传的文件直接带分数字段。

用法：
    python tools/backfill_tier_scores.py --dry-run   # 只核对，不写库
    python tools/backfill_tier_scores.py             # 回填（幂等，可重复执行）

回填后需重启后端服务清掉 read_merged 进程内缓存。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / 'agent' / 'data' / 'atlas.db'

# 文件 id → Excel 绝对路径。后端仓库的官方文件以 id=14/16/27 为准；
# id=32 是储能企业表的误传副本，名单与 14 完全一致，一并回填保持一致。
SCORE_COLUMNS = {
    '行业地位': 'position',
    '技术壁垒': 'tech',
    '市场份额': 'share',
    '规模盈利': 'scale',
    '客户结构': 'customer',
    '环节价值': 'linkValue',
    '主业纯度': 'purity',
    '总分': 'total',
}

CLOUD = Path(r'C:\Users\周展鹏\Documents\WPS Cloud Files\.488870722\cachedata')
FILES = [
    (14, '储能_企业信息表_20261127.xlsx', CLOUD / 'C2E9D92D0AF44F2080D357B679FFD016' / '储能_企业信息表_20261127.xlsx'),
    # id=32 是同名副本，后端合并时后上传者覆盖 id=14，必须一并回填。
    (32, '储能__企业信息表_20261127.xlsx', CLOUD / '818F0CEE8177453183ACBE99D1B3A570' / '储能__企业信息表_20261127.xlsx'),
    (16, '算力_企业信息表_20261201.xlsx', CLOUD / '4ACCBC5276104D4BA5FE150DFEB4D638' / '算力_企业信息表_20261201.xlsx'),
    (27, '集成电路_企业信息表_20261202.xlsx', CLOUD / 'E08E565C2F0D4ABB83AAF65146CFC8EA' / '集成电路_企业信息表_20261202.xlsx'),
]

# 集成电路表在同一路径下有多个版本，按后端文件名自动兜底查找。
def locate(fid: int, filename: str, preferred: Path) -> Path | None:
    if preferred.exists():
        return preferred
    hits = list(CLOUD.glob(f'*/{filename}'))
    if not hits:
        alt = filename.replace('_', '__', 1)
        hits = list(CLOUD.glob(f'*/{alt}'))
    return hits[0] if hits else None


def parse_score(value):
    text = str(value or '').replace(',', '').strip()
    if not text or text in {'—', '-', '–'}:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def read_scores(path: Path) -> dict[str, dict]:
    # 集成电路表带 openpyxl 不兼容的样式（Fill() takes no arguments），
    # 统一走 zip + XML 读取，和前端 SheetJS 一样只看单元格值。
    import html
    import re
    import zipfile

    with zipfile.ZipFile(path) as archive:
        shared = []
        if 'xl/sharedStrings.xml' in archive.namelist():
            xml = html.unescape(archive.read('xl/sharedStrings.xml').decode('utf-8', 'replace'))
            for item in re.findall(r'<si>(.*?)</si>', xml, re.S):
                shared.append(''.join(re.findall(r'<t[^>]*>(.*?)</t>', item, re.S)))
        # 部分表（算力）把中文写成 &#25152; 这类数字实体，必须 unescape 才能匹配列名。
        # 集成电路表的企业在 sheet2（企业主表），按「含有分数表头」的工作表自动选择。
        sheet_names = sorted(
            (name for name in archive.namelist() if re.match(r'xl/worksheets/sheet\d+\.xml$', name)),
            key=lambda name: int(re.search(r'sheet(\d+)', name).group(1)),
        )
        rows = []
        header = []
        for sheet_name in sheet_names:
            candidate = html.unescape(archive.read(sheet_name).decode('utf-8', 'replace'))
            candidate_rows = []
            for row_xml in re.findall(r'<row[^>]*>(.*?)</row>', candidate, re.S):
                cells = []
                for cell in re.findall(r'<c\b([^>]*)>(.*?)</c>|<c\b([^>]*)/>', row_xml, re.S):
                    attrs, body = (cell[0], cell[1]) if cell[0] else (cell[2], '')
                    ref = re.search(r'r="([A-Z]+)\d+"', attrs)
                    letters = ref.group(1) if ref else ''
                    col = 0
                    for ch in letters:
                        col = col * 26 + (ord(ch) - 64)
                    col -= 1
                    match = re.search(r'<v>(.*?)</v>', body, re.S)
                    raw = match.group(1) if match else ''
                    if 't="s"' in attrs and raw:
                        value = shared[int(raw)] if int(raw) < len(shared) else ''
                    elif 't="inlineStr"' in attrs:
                        value = ''.join(re.findall(r'<t[^>]*>(.*?)</t>', body, re.S))
                    else:
                        value = raw
                    while len(cells) <= col:
                        cells.append('')
                    cells[col] = value
                candidate_rows.append(cells)
            candidate_header = [str(cell or '').strip() for cell in (candidate_rows[0] if candidate_rows else [])]
            # 得分列 + 企业名称齐全的才是企业主表；集成电路表有两张 sheet。
            if '企业名称' in candidate_header and '总分' in candidate_header:
                rows = candidate_rows
                header = candidate_header
                break

    idx = {label: header.index(label) for label in SCORE_COLUMNS if label in header}
    missing = set(SCORE_COLUMNS) - set(idx)
    if missing:
        raise RuntimeError(f'{path.name} 缺少分数列: {sorted(missing)}')
    name_idx = header.index('企业名称')
    result = {}
    for row in rows[1:]:
        name = str(row[name_idx] if name_idx < len(row) else '').strip()
        if not name:
            continue
        scores = {}
        for label, key in SCORE_COLUMNS.items():
            col = idx[label]
            value = parse_score(row[col] if col < len(row) else '')
            if value is not None:
                scores[key] = value
        result[name] = scores
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--dry-run', action='store_true', help='只核对，不写库')
    args = parser.parse_args()

    if not DB.exists():
        raise SystemExit(f'数据库不存在: {DB}')
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row

    plans = []
    for fid, filename, preferred in FILES:
        path = locate(fid, filename, preferred)
        if not path:
            print(f'[跳过] file {fid} {filename}: 找不到 Excel')
            continue
        scores_by_name = read_scores(path)
        row = con.execute('SELECT file_name, payload_json FROM atlas_files WHERE id=?', (fid,)).fetchone()
        if not row:
            print(f'[跳过] file {fid}: 后端不存在')
            continue
        payload = json.loads(row['payload_json'] or '{}')
        companies = (payload.get('data') or {}).get('companies') or []
        hit = 0
        filled = 0
        blank = 0
        sample = None
        for company in companies:
            name = str(company.get('name') or '').strip()
            scores = scores_by_name.get(name)
            if scores is None:
                continue
            hit += 1
            company['tierScores'] = scores
            company['scoreSource'] = '管理员上传 Excel'
            if scores:
                filled += 1
            else:
                blank += 1
            if '思源电气股份' in name:
                sample = (name, scores)
        print(f'file {fid:>2} {row["file_name"]:<34} Excel {len(scores_by_name):>5} 家 / 后端 {len(companies):>5} 家 '
              f'→ 命中 {hit:>5}（有分 {filled}，全— {blank}）')
        if sample:
            print('  思源电气:', sample[1])
        plans.append((fid, filename, payload))

    if args.dry_run:
        print('\n(dry-run，未写库)')
        return

    backup_dir = ROOT / 'agent' / 'data' / 'backups'
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    backup = backup_dir / f'atlas-before-tier-scores-{stamp}.db'
    con.close()
    shutil.copy2(DB, backup)
    print(f'\n已备份: {backup}')

    con = sqlite3.connect(DB)
    for fid, filename, payload in plans:
        con.execute(
            'UPDATE atlas_files SET payload_json=? WHERE id=?',
            (json.dumps(payload, ensure_ascii=False, separators=(',', ':')), fid),
        )
    con.commit()
    con.close()
    print(f'回填完成：{len(plans)} 个文件。请重启后端服务以刷新合并缓存。')


if __name__ == '__main__':
    main()
