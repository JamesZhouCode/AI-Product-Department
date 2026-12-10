"""管理员上传 Excel 的后端落库存储层（SQLite，纯标准库）。

覆盖口径（按文件）：
- (industry_group, file_name) 唯一，同名文件再次上传时整包替换
  （原件 + 解析数据级联删除重建），不同名文件互不影响；
- 合并读取按 uploaded_at 升序逐文件叠加：企业按 id、关系按
  from|to|type|来源表|日期、详情按 company_id，后上传者覆盖先上传者；
- 删除单个文件后，该文件的贡献在整个合并结果中立即消失；删除时整行归档
  到 atlas_deleted_files（回收站），可原样恢复，保留 30 天后自动清理；
- 删除到该产业组一份文件不剩时写入「已清空」标记：此后合并读取返回
  空数据（企业/关系均为空），而不是 None（None 表示从未上传、前端回落到
  内置静态分片）。「恢复默认数据」走 delete_group，会连标记一起清掉。
- Excel 原件以 BLOB 存库，可随时取回重新解析。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS atlas_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  industry_group TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_kind TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  content_sha256 TEXT NOT NULL DEFAULT '',
  uploaded_at TEXT NOT NULL,
  content BLOB,
  payload_json TEXT NOT NULL DEFAULT '{}',
  summary_json TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_atlas_files_group_name
  ON atlas_files(industry_group, file_name);
CREATE TABLE IF NOT EXISTS atlas_group_state (
  industry_group TEXT PRIMARY KEY,
  cleared_at TEXT NOT NULL DEFAULT '',
  cleared_files INTEGER NOT NULL DEFAULT 0
);
-- 回收站：删除单个文件时整行归档到这里，支持恢复；超过保留天数的由 purge_expired 清掉。
CREATE TABLE IF NOT EXISTS atlas_deleted_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL DEFAULT 0,
  industry_group TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_kind TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  content_sha256 TEXT NOT NULL DEFAULT '',
  uploaded_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  company_count INTEGER NOT NULL DEFAULT 0,
  record_count INTEGER NOT NULL DEFAULT 0,
  content BLOB,
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ix_atlas_deleted_group
  ON atlas_deleted_files(industry_group, deleted_at DESC);
"""

# 回收站保留天数：超过后启动时自动清理（0 表示永久保留）。
TRASH_RETENTION_DAYS = 30

# 合并后返回给前端的 payload 版本号：与 readAtlasOverride 的 STORAGE_VERSION 对齐。
MERGED_VERSION = 3

# 企业资质口径（企业信息表 7 个「（是/否）」列），与前端 shared/qualifications.js 一致。
QUALIFICATION_KEYS = (
    "highTech",
    "techSme",
    "littleGiant",
    "srdiSme",
    "techInnovationDemo",
    "manufacturingChampion",
    "innovativeSme",
)

# SQLite 变量单条语句上限，executemany 不受限，此处仅用于防御性分批。
_CHUNK = 400

# 六个产业组 id（与前端 chainPalette.js 的 INDUSTRY_PALETTE.id 一致）。
GROUP_IDS = {
    "integrated-circuit",
    "power",
    "storage",
    "biomed",
    "ai",
    "compute",
}

# 中文标签/别名 → 组 id（对齐前端 INDUSTRY_PALETTE.aliases）。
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


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def relation_key(relation: dict) -> str:
    """关系去重键：同名同向同源的关系视为一条，新数据覆盖旧数据。"""
    parts = (
        str(relation.get("from") or ""),
        str(relation.get("to") or ""),
        str(relation.get("relationType") or ""),
        str(relation.get("sourceTable") or ""),
        str(relation.get("relDate") or ""),
    )
    return "|".join(parts)


def capital_event_key(event: dict) -> str:
    """资本市场波动事件去重键：同一企业 + 类型 + 受理日期 + 金额视为一条。"""
    return "|".join(
        str(event.get(key) or "").strip()
        for key in ("name", "type", "acceptedAt", "amount")
    )


def project_event_key(event: dict) -> str:
    """项目信息事件去重键：同一企业 + 项目名称 + 开始时间 + 项目类型。"""
    return "|".join(
        str(event.get(key) or "").strip()
        for key in ("name", "projectName", "startedAt", "type")
    )


def bidding_event_key(event: dict) -> str:
    """招投标事件去重键：企业 + 角色 + 项目名称 + 公告日期 + 公告标题。"""
    return "|".join(
        str(event.get(key) or "").strip()
        for key in ("name", "role", "projectName", "date", "title")
    )


def bond_event_key(event: dict) -> str:
    """债券发行事件去重键：发行人 + 债券名称 + 受理日期（同一只债只留一条）。"""
    return "|".join(
        str(event.get(key) or "").strip()
        for key in ("name", "title", "acceptedAt")
    )


# 营销状态档位（与前端 marketingModel.js 的 MARKETING_STATUS_ORDER 一致）。
MARKETING_REACH_ORDER = ["marketing", "account", "deposit", "loan", "fee", "settlement"]


def payload_summary_from_dict(payload) -> dict:
    """从已解析的 payload 里数出各类记录条数（写库时顺手算，避免读时再解析）。"""
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return {
            "companyCount": 0,
            "relationCount": 0,
            "capitalCount": 0,
            "projectCount": 0,
            "biddingCount": 0,
            "bondCount": 0,
            "marketingCount": 0,
        }

    def count(key):
        value = data.get(key)
        return len(value) if isinstance(value, list) else 0

    return {
        "companyCount": count("companies"),
        "relationCount": count("relations"),
        "capitalCount": count("capitalEvents"),
        "projectCount": count("projectEvents"),
        "biddingCount": count("biddingEvents"),
        "bondCount": count("bondEvents"),
        "marketingCount": count("marketingRecords"),
    }


def payload_summary(payload_json) -> dict:
    """同上，但入参是库里的 JSON 文本（迁移历史行时用）。解析失败按全 0 处理。"""
    try:
        return payload_summary_from_dict(json.loads(payload_json or "{}"))
    except (TypeError, ValueError):
        return payload_summary_from_dict({})


def payload_counts(payload_json) -> tuple:
    """从解析数据里取规模：(企业数, 记录总数)。

    记录总数 = 企业 + 关系 + 各类事件，用于回收站列表给出「删掉的是多大一份」。
    解析失败一律返回 (0, 0)，不让回收站因为一条脏数据整体报错。
    """
    try:
        payload = json.loads(payload_json or "{}")
    except (TypeError, ValueError):
        return 0, 0
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return 0, 0
    companies = data.get("companies")
    company_count = len(companies) if isinstance(companies, list) else 0
    record_count = company_count
    for key, value in data.items():
        if key == "companies" or not isinstance(value, list):
            continue
        record_count += len(value)
    return company_count, record_count


def chain_label_key(label) -> str:
    """环节名归一：去空白与常见分隔符，用于骨架表与企业表对齐。"""
    text = str(label or "").strip()
    for token in (" ", "\u3000", "\t", "·", "•", "・", "-", "—", "_", "/", "、", ",", "，", ".", "。", "(", ")", "（", "）"):
        text = text.replace(token, "")
    return text


def chain_order_rank(label, order: list):
    """环节在骨架表里的位次：名称全等优先，差一两个字的写法用最长公共前缀兜底。"""
    key = chain_label_key(label)
    if not key:
        return None
    for index, item in enumerate(order):
        if chain_label_key(item) == key:
            return index
    best = None
    for index, item in enumerate(order):
        other = chain_label_key(item)
        shared = 0
        while shared < len(key) and shared < len(other) and key[shared] == other[shared]:
            shared += 1
        # 至少 4 个字相同才算同一环节，避免「算力设备」和「算力服务」被串到一起。
        if shared >= 4 and (best is None or index < best):
            best = index
    return best


def order_by_chain_order(entries: list, order: list, label_key: str = "label") -> list:
    """按骨架表序号重排环节列表；骨架表没列到的排在最后，保持原有先后。"""
    if not entries or not order:
        return entries
    inf = float("inf")
    decorated = []
    for index, entry in enumerate(entries):
        rank = chain_order_rank((entry or {}).get(label_key), order)
        decorated.append((inf if rank is None else rank, index, entry))
    decorated.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in decorated]


def reorder_atlas_palette(palette: list, order: list) -> list:
    """调色板跟着一级环节一起重排。

    颜色跟着环节走（不重新分配，避免地图点位与图例变色），
    展示用的编号与上下布局按新顺序重算，保证图谱左右两列仍然交替。
    """
    if not palette or not order:
        return palette
    ordered = order_by_chain_order(palette, order)
    result = []
    for index, group in enumerate(ordered):
        item = dict(group or {})
        code = f"{index + 1:02d}"
        side = "top" if index % 2 == 0 else "bottom"
        item["code"] = code
        item["side"] = side
        atlas = item.get("atlas")
        if isinstance(atlas, dict):
            item["atlas"] = {**atlas, "code": code, "side": side}
        result.append(item)
    return result


def _common_subsequence_length(left: str, right: str) -> int:
    """最长公共子序列长度：二级环节常有「载板 / 覆铜版」这类一字之差。"""
    previous = [0] * (len(right) + 1)
    for i in range(1, len(left) + 1):
        current = [0] * (len(right) + 1)
        for j in range(1, len(right) + 1):
            if left[i - 1] == right[j - 1]:
                current[j] = previous[j - 1] + 1
            else:
                current[j] = max(previous[j], current[j - 1])
        previous = current
    return previous[len(right)]


def sector_similarity(left, right) -> float:
    """二级环节名称相似度（0~1），用于把企业表的写法对到骨架表的序号上。"""
    a = chain_label_key(left)
    b = chain_label_key(right)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    shorter, longer = sorted((len(a), len(b)))
    if a in b or b in a:
        return shorter / longer
    return _common_subsequence_length(a, b) / longer


def order_sectors_by_skeleton(sectors: list, order: list) -> list:
    """按骨架表的二级环节顺序重排；匹配不上的排最后，保持原有先后。"""
    items = [str(item) for item in (sectors or []) if item]
    refs = [str(item) for item in (order or []) if item]
    if len(items) < 2 or not refs:
        return items
    decorated = []
    for index, sector in enumerate(items):
        best_rank = None
        best_score = 0.0
        for ref_index, ref in enumerate(refs):
            score = sector_similarity(sector, ref)
            if score > best_score + 1e-9:
                best_score = score
                best_rank = ref_index
        rank = best_rank if best_score >= 0.45 else float("inf")
        decorated.append((float("inf") if rank is None else rank, index, sector))
    decorated.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in decorated]


def skeleton_sectors_for(chain, chain_sectors: dict) -> list:
    """按一级环节名找骨架表里的二级环节清单（差一两个字时用公共前缀兜底）。"""
    if not chain_sectors:
        return []
    names = list(chain_sectors.keys())
    rank = chain_order_rank(chain, names)
    if rank is not None:
        return chain_sectors[names[rank]] or []
    return []


def skeleton_tertiary_groups_for(chain, chain_tertiary: dict) -> dict:
    """按一级环节名找骨架表里的「二级 → 三级」分组（集成电路专有三层结构）。"""
    if not chain_tertiary or not isinstance(chain_tertiary, dict):
        return {}
    names = list(chain_tertiary.keys())
    rank = chain_order_rank(chain, names)
    if rank is None:
        return {}
    groups = chain_tertiary[names[rank]]
    return groups if isinstance(groups, dict) else {}


def skeleton_tertiary_for(chain, chain_tertiary: dict) -> list:
    """骨架表里某个一级环节的三级环节清单（按二级分组顺序拉平）。"""
    groups = skeleton_tertiary_groups_for(chain, chain_tertiary)
    return [str(item) for items in groups.values() for item in (items or []) if item]


def merge_chain_tertiary(target: dict, source: dict) -> dict:
    """多张骨架表的三级结构合并：一级 / 二级同名合并，三级按出现顺序去重。"""
    if not source or not isinstance(source, dict):
        return target
    for chain, groups in source.items():
        if not chain or not isinstance(groups, dict):
            continue
        chain_key_value = chain_label_key(chain)
        existing_chain = next(
            (name for name in target if chain_label_key(name) == chain_key_value), chain
        )
        bucket = target.setdefault(existing_chain, {})
        for parent, items in groups.items():
            if not parent:
                continue
            parent_key = chain_label_key(parent)
            existing_parent = next(
                (name for name in bucket if chain_label_key(name) == parent_key), parent
            )
            values = bucket.setdefault(existing_parent, [])
            for item in items or []:
                if not item:
                    continue
                if any(chain_label_key(value) == chain_label_key(item) for value in values):
                    continue
                values.append(str(item))
    return target


def marketing_record_key(record: dict) -> str:
    """营销记录去重键：统一社会信用代码优先，没有代码时退到工商全称。"""
    code = str(record.get("creditCode") or "").strip()
    if code:
        return code
    return str(record.get("name") or "").strip()


def marketing_state_from_record(record: dict) -> dict:
    """营销记录 → company.marketing（前端地图标签条与详情卡直接读）。

    与前端 buildMarketingState 同口径：statuses 按档位从高到低，status 取最高档；
    表里没有的企业不挂该字段，即「未营销」。
    """
    reached = [
        status
        for field, status in (
            ("marketed", "marketing"),
            ("account", "account"),
            ("deposit", "deposit"),
            ("loan", "loan"),
            ("fee", "fee"),
            ("settlement", "settlement"),
        )
        if record.get(field)
    ]
    statuses = [key for key in reversed(MARKETING_REACH_ORDER) if key in reached]
    return {
        "status": statuses[0] if statuses else "none",
        "statuses": statuses,
        "marketed": bool(record.get("marketed")),
        "account": bool(record.get("account")),
        "deposit": bool(record.get("deposit")),
        "loan": bool(record.get("loan")),
        "fee": bool(record.get("fee")),
        # 重点产品结算：企业营销信息表已有该列时才为真，缺列即 False。
        "settlement": bool(record.get("settlement")),
        "depositLevel": str(record.get("depositLevel") or ""),
        "loanLevel": str(record.get("loanLevel") or ""),
        "feeLevel": str(record.get("feeLevel") or ""),
        "settlementLevel": str(record.get("settlementLevel") or ""),
        "source": "企业营销信息表",
    }


def attach_marketing_states(companies: list, records: list) -> None:
    """把营销状态按「信用代码优先、工商全称兜底」挂到企业上（原地修改）。"""
    if not companies or not records:
        return
    by_code: dict = {}
    by_name: dict = {}
    for record in records:
        code = str(record.get("creditCode") or "").strip()
        if code:
            by_code[code] = record
        name = str(record.get("name") or "").strip()
        if name:
            by_name[name] = record
    for company in companies:
        code = str(company.get("creditCode") or "").strip()
        matched = (by_code.get(code) if code else None) or by_name.get(
            str(company.get("name") or "").strip()
        )
        if matched:
            company["marketing"] = marketing_state_from_record(matched)


def _attach_events(companies: list, events: list, field: str, date_field: str) -> None:
    """把事件按「信用代码优先、工商全称兜底」挂到企业对象上（原地修改）。"""
    if not companies or not events:
        return
    by_code: dict = {}
    by_name: dict = {}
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
        # 信用代码命中的事件 + 「仅有工商全称」的事件都要合并：项目表 / 资本表里
        # 大量行没有信用代码，只按代码取会漏掉同企业的这些事件。
        matched: list = []
        seen: set = set()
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


def attach_capital_events(companies: list, events: list) -> None:
    """资本市场波动事件 → company.capitalEvents（按受理日期倒序）。"""
    _attach_events(companies, events, "capitalEvents", "acceptedAt")


def attach_project_events(companies: list, events: list) -> None:
    """项目信息事件 → company.projectEvents（按项目开始时间倒序）。"""
    _attach_events(companies, events, "projectEvents", "startedAt")


def attach_bidding_events(companies: list, events: list) -> None:
    """招投标事件 → company.biddingEvents（按公告日期倒序）。"""
    _attach_events(companies, events, "biddingEvents", "date")


def attach_bond_events(companies: list, events: list) -> None:
    """债券发行事件 → company.bondEvents（按受理日期倒序）。"""
    _attach_events(companies, events, "bondEvents", "acceptedAt")


def normalize_group(value: str) -> str:
    """与前端 industryGroupFor 对齐：中文标签/别名统一归到六个产业组 id。

    前端历史上把「储能产业链」这类中文名直接传给后端，若不归一会写成
    `储能产业链` 分组，而地图/图谱读取用 `storage`，两边永远对不上。
    """
    text = str(value or "").strip().lower()
    for ch in ("（", "）", "(", ")", " ", "·", "。", ".", "、", "“", "”", "‘", "’", "：", ":", "_"):
        text = text.replace(ch, "")
    if text in GROUP_IDS:
        return text
    return INDUSTRY_GROUP_ALIASES.get(text, text)


class AtlasStore:
    """按文件覆盖的管理员上传数据仓库。"""

    def __init__(self, db_path):
        self._path = Path(db_path)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self._path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA busy_timeout=5000")
        self._conn.executescript(SCHEMA)
        self._conn.commit()
        # 合并结果缓存：关系表可达数十万行，每次请求重新 json.loads + 合并要数秒，
        # 而前端每次切页/刷新都会读一次。用「文件行指纹」做失效判断。
        self._merged_cache: dict = {}
        # 链外供销关系索引缓存（选中企业时展开的对端，见 _offchain_index）。
        self._offchain_cache: dict = {}
        # 分组统计缓存：/api/health 每次都要报企业数，若每次 json.loads 全部
        # payload（关系表几十 MB）要 2s 以上，前端 1.5s 健康探测会误判「未连接」。
        self._stats_cache = None
        self._migrate_group_keys()
        self._migrate_file_summary()
        self._migrate_deleted_columns()
        # 回收站保留期清理：过期记录在启动时一次性清掉，避免无限膨胀。
        try:
            self.purge_expired()
        except Exception:  # noqa: BLE001 —— 清理失败不应阻断服务启动
            pass

    def _migrate_group_keys(self) -> None:
        """把历史上按中文标签落库的分组键收敛到组 id（一次写入即自愈）。"""
        with self._lock:
            rows = self._conn.execute(
                "SELECT DISTINCT industry_group FROM atlas_files"
            ).fetchall()
            for row in rows:
                old = row["industry_group"]
                new = normalize_group(old)
                if new == old:
                    continue
                # 目标组已有同名文件时由唯一索引触发 REPLACE，保留迁移过来的这份。
                self._conn.execute(
                    "UPDATE OR REPLACE atlas_files SET industry_group=? WHERE industry_group=?",
                    (new, old),
                )
            states = self._conn.execute(
                "SELECT industry_group, cleared_at, cleared_files FROM atlas_group_state"
            ).fetchall()
            for row in states:
                old = row["industry_group"]
                new = normalize_group(old)
                if new == old:
                    continue
                self._conn.execute(
                    "INSERT OR REPLACE INTO atlas_group_state"
                    "(industry_group, cleared_at, cleared_files) VALUES(?,?,?)",
                    (new, row["cleared_at"], row["cleared_files"]),
                )
                self._conn.execute(
                    "DELETE FROM atlas_group_state WHERE industry_group=?", (old,)
                )
            # 回收站同样收敛分组键，否则恢复时找不到记录。
            trash = self._conn.execute(
                "SELECT DISTINCT industry_group FROM atlas_deleted_files"
            ).fetchall()
            for row in trash:
                old = row["industry_group"]
                new = normalize_group(old)
                if new == old:
                    continue
                self._conn.execute(
                    "UPDATE atlas_deleted_files SET industry_group=? WHERE industry_group=?",
                    (new, old),
                )
            self._conn.commit()

    def _migrate_file_summary(self) -> None:
        """给文件表补 summary_json 并回填一次。

        文件清单原本每次都要 json.loads 全部 payload 才能数出企业/关系条数，
        关系表一份就几十 MB，接口要 5~6 秒。把这几项计数在写入时算好存下来，
        清单读取变成纯 SQL，面板秒开。
        """
        with self._lock:
            cols = {
                row["name"]
                for row in self._conn.execute("PRAGMA table_info(atlas_files)").fetchall()
            }
            if "summary_json" not in cols:
                self._conn.execute(
                    "ALTER TABLE atlas_files ADD COLUMN summary_json TEXT NOT NULL DEFAULT ''"
                )
            rows = self._conn.execute(
                "SELECT id, payload_json FROM atlas_files WHERE summary_json=''"
            ).fetchall()
            for row in rows:
                self._conn.execute(
                    "UPDATE atlas_files SET summary_json=? WHERE id=?",
                    (json.dumps(payload_summary(row["payload_json"]), ensure_ascii=False), row["id"]),
                )
            self._conn.commit()

    def _migrate_deleted_columns(self) -> None:
        """给旧库的回收站补上规模两列，并回填历史记录的数值。"""
        with self._lock:
            cols = {
                row["name"]
                for row in self._conn.execute(
                    "PRAGMA table_info(atlas_deleted_files)"
                ).fetchall()
            }
            added = False
            for name in ("company_count", "record_count"):
                if name not in cols:
                    self._conn.execute(
                        f"ALTER TABLE atlas_deleted_files ADD COLUMN {name}"
                        " INTEGER NOT NULL DEFAULT 0"
                    )
                    added = True
            if added:
                rows = self._conn.execute(
                    "SELECT id, payload_json FROM atlas_deleted_files"
                    " WHERE company_count=0 AND record_count=0"
                ).fetchall()
                for row in rows:
                    companies, records = payload_counts(row["payload_json"])
                    self._conn.execute(
                        "UPDATE atlas_deleted_files SET company_count=?, record_count=?"
                        " WHERE id=?",
                        (companies, records, row["id"]),
                    )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ---- 写入 ------------------------------------------------------------

    def upsert_file(self, industry_group, file_name, file_kind, content, payload=None):
        """上传或覆盖一个文件：同名旧档整包删除后写入新档。

        payload: {"data": <前端解析出的完整数据源对象>, "details": {companyId: {field: value}}}
        返回文件行 id。
        """
        group = normalize_group(industry_group)
        name = str(file_name or "").strip() or "未命名文件"
        blob = bytes(content or b"")
        payload_json = json.dumps(payload or {}, ensure_ascii=False)
        with self._lock:
            cur = self._conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                old = cur.execute(
                    "SELECT id FROM atlas_files WHERE industry_group=? AND file_name=?",
                    (group, name),
                ).fetchone()
                if old:
                    cur.execute("DELETE FROM atlas_files WHERE id=?", (old["id"],))
                cur.execute(
                    "INSERT INTO atlas_files(industry_group, file_name, file_kind, file_size,"
                    " content_sha256, uploaded_at, content, payload_json, summary_json)"
                    " VALUES(?,?,?,?,?,?,?,?,?)",
                    (
                        group,
                        name,
                        str(file_kind or ""),
                        len(blob),
                        hashlib.sha256(blob).hexdigest(),
                        utc_now(),
                        sqlite3.Binary(blob),
                        payload_json,
                        json.dumps(payload_summary_from_dict(payload or {}), ensure_ascii=False),
                    ),
                )
                file_id = cur.lastrowid
                # 有文件重新进来 → 取消「已清空」标记，恢复上传数据源语义。
                cur.execute(
                    "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
                )
                self._conn.commit()
                self._merged_cache.clear()
                self._offchain_cache.clear()
                self._stats_cache = None
                return file_id
            except Exception:
                self._conn.rollback()
                raise

    def write_payload(self, file_id, payload):
        """单独更新某文件的解析结果（整包覆盖）。返回是否命中文件。"""
        payload_json = json.dumps(payload or {}, ensure_ascii=False)
        with self._lock:
            cur = self._conn.execute(
                "UPDATE atlas_files SET payload_json=?, summary_json=? WHERE id=?",
                (
                    payload_json,
                    json.dumps(payload_summary_from_dict(payload or {}), ensure_ascii=False),
                    int(file_id),
                ),
            )
            self._conn.commit()
            self._merged_cache.clear()
            self._offchain_cache.clear()
            self._stats_cache = None
            return cur.rowcount > 0

    def file_group(self, file_id):
        """反查文件所属产业组；文件不存在返回 None。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT industry_group FROM atlas_files WHERE id=?", (int(file_id),)
            ).fetchone()
        return row["industry_group"] if row else None

    def delete_file(self, file_id):
        """删除单个文件：整行归档到回收站后再删除。返回归档信息或 None。

        该文件的贡献（企业/关系/详情）会随合并读取一起消失；若删完后
        该产业组一份不剩，写入「已清空」标记，让前端拿到空数据而不是
        回落到内置静态分片。

        归档在同一个事务里完成，误删可通过 restore_file 原样恢复。
        """
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM atlas_files WHERE id=?", (int(file_id),)
            ).fetchone()
            if not row:
                return None
            group = row["industry_group"]
            company_count, record_count = payload_counts(row["payload_json"])
            cur = self._conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                cur.execute(
                    "INSERT INTO atlas_deleted_files(source_id, industry_group, file_name,"
                    " file_kind, file_size, content_sha256, uploaded_at, deleted_at,"
                    " company_count, record_count, content, payload_json)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        row["id"],
                        group,
                        row["file_name"],
                        row["file_kind"] or "",
                        row["file_size"] or 0,
                        row["content_sha256"] or "",
                        row["uploaded_at"],
                        utc_now(),
                        company_count,
                        record_count,
                        row["content"],
                        row["payload_json"] or "{}",
                    ),
                )
                trash_id = cur.lastrowid
                cur.execute("DELETE FROM atlas_files WHERE id=?", (int(file_id),))
                remaining = cur.execute(
                    "SELECT COUNT(*) FROM atlas_files WHERE industry_group=?", (group,)
                ).fetchone()[0]
                if remaining == 0:
                    cur.execute(
                        "INSERT OR REPLACE INTO atlas_group_state"
                        "(industry_group, cleared_at, cleared_files) VALUES(?,?,?)",
                        (group, utc_now(), 0),
                    )
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
            self._invalidate()
            return {
                "trashId": trash_id,
                "fileName": row["file_name"],
                "industryGroup": group,
                "remaining": remaining,
            }

    # ---- 回收站 ----------------------------------------------------------

    def list_deleted(self, industry_group):
        """回收站列表（不含原件与解析数据本体，只给元信息）。"""
        group = normalize_group(industry_group)
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, source_id, industry_group, file_name, file_kind, file_size,"
                " uploaded_at, deleted_at, company_count, record_count,"
                " length(payload_json) AS payload_size"
                " FROM atlas_deleted_files WHERE industry_group=?"
                " ORDER BY deleted_at DESC, id DESC",
                (group,),
            ).fetchall()
        return [
            {
                "id": row["id"],
                "sourceId": row["source_id"],
                "industryGroup": row["industry_group"],
                "fileName": row["file_name"],
                "kind": row["file_kind"],
                "size": row["file_size"],
                "uploadedAt": row["uploaded_at"],
                "deletedAt": row["deleted_at"],
                "companyCount": row["company_count"],
                "recordCount": row["record_count"],
                "payloadSize": row["payload_size"],
            }
            for row in rows
        ]

    def restore_file(self, trash_id):
        """从回收站恢复一个文件。

        返回 {"fileId", "fileName", "overwrote", "industryGroup"}；未命中返回 None。
        同名文件已存在时把它也归档进回收站（等价于一次覆盖上传），避免
        UNIQUE(industry_group, file_name) 冲突导致恢复失败。
        """
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM atlas_deleted_files WHERE id=?", (int(trash_id),)
            ).fetchone()
            if not row:
                return None
            group = normalize_group(row["industry_group"])
            cur = self._conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                clash = cur.execute(
                    "SELECT * FROM atlas_files WHERE industry_group=? AND file_name=?",
                    (group, row["file_name"]),
                ).fetchone()
                if clash:
                    cur.execute(
                        "INSERT INTO atlas_deleted_files(source_id, industry_group, file_name,"
                        " file_kind, file_size, content_sha256, uploaded_at, deleted_at,"
                        " content, payload_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (
                            clash["id"],
                            group,
                            clash["file_name"],
                            clash["file_kind"] or "",
                            clash["file_size"] or 0,
                            clash["content_sha256"] or "",
                            clash["uploaded_at"],
                            utc_now(),
                            clash["content"],
                            clash["payload_json"] or "{}",
                        ),
                    )
                    cur.execute("DELETE FROM atlas_files WHERE id=?", (clash["id"],))
                cur.execute(
                    "INSERT INTO atlas_files(industry_group, file_name, file_kind, file_size,"
                    " content_sha256, uploaded_at, content, payload_json, summary_json)"
                    " VALUES(?,?,?,?,?,?,?,?,?)",
                    (
                        group,
                        row["file_name"],
                        row["file_kind"] or "",
                        row["file_size"] or 0,
                        row["content_sha256"] or "",
                        row["uploaded_at"],
                        row["content"],
                        row["payload_json"] or "{}",
                        # 回收站只存了总量，恢复时按原件重算一次完整计数。
                        json.dumps(payload_summary(row["payload_json"]), ensure_ascii=False),
                    ),
                )
                file_id = cur.lastrowid
                cur.execute("DELETE FROM atlas_deleted_files WHERE id=?", (int(trash_id),))
                # 有文件回来 → 取消「已清空」标记。
                cur.execute("DELETE FROM atlas_group_state WHERE industry_group=?", (group,))
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
            self._invalidate()
            return {
                "fileId": file_id,
                "fileName": row["file_name"],
                "industryGroup": group,
                "overwrote": bool(clash),
            }

    def purge_deleted(self, trash_id):
        """从回收站彻底删除一条记录。返回是否命中。"""
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM atlas_deleted_files WHERE id=?", (int(trash_id),)
            )
            self._conn.commit()
            return cur.rowcount > 0

    def purge_all_deleted(self, industry_group):
        """清空某产业组的回收站。返回删除条数。"""
        group = normalize_group(industry_group)
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM atlas_deleted_files WHERE industry_group=?", (group,)
            )
            self._conn.commit()
            return cur.rowcount

    def purge_expired(self, days=TRASH_RETENTION_DAYS):
        """清理超过保留期的回收站记录（启动时调用）。返回清理条数。"""
        if not days or days <= 0:
            return 0
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM atlas_deleted_files WHERE deleted_at < ?", (cutoff,)
            )
            self._conn.commit()
            return cur.rowcount

    def _invalidate(self):
        """写入/删除后统一失效三处缓存。"""
        self._merged_cache.clear()
        self._offchain_cache.clear()
        self._stats_cache = None

    def delete_group(self, industry_group):
        """清空整个产业组的上传数据（恢复默认数据源）。返回归档的文件数。

        每个文件都先归档进回收站再删除，误清空后可逐个恢复；
        同时清掉「已清空」标记 —— 恢复默认后应回到内置静态分片，
        而不是继续显示空数据。
        """
        group = normalize_group(industry_group)
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM atlas_files WHERE industry_group=?", (group,)
            ).fetchall()
            cur = self._conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                for row in rows:
                    cur.execute(
                        "INSERT INTO atlas_deleted_files(source_id, industry_group, file_name,"
                        " file_kind, file_size, content_sha256, uploaded_at, deleted_at,"
                        " content, payload_json) VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (
                            row["id"],
                            group,
                            row["file_name"],
                            row["file_kind"] or "",
                            row["file_size"] or 0,
                            row["content_sha256"] or "",
                            row["uploaded_at"],
                            utc_now(),
                            row["content"],
                            row["payload_json"] or "{}",
                        ),
                    )
                cur.execute("DELETE FROM atlas_files WHERE industry_group=?", (group,))
                cur.execute(
                    "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
                )
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
            self._invalidate()
            return len(rows)

    def cleared_state(self, industry_group):
        """该产业组是否处于「已清空」状态（删光了上传文件）。"""
        group = normalize_group(industry_group)
        with self._lock:
            row = self._conn.execute(
                "SELECT cleared_at FROM atlas_group_state WHERE industry_group=?",
                (group,),
            ).fetchone()
        return row["cleared_at"] if row else None

    # ---- 读取 ------------------------------------------------------------

    def list_files(self, industry_group):
        group = normalize_group(industry_group)
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, file_name, file_kind, file_size, uploaded_at, summary_json"
                " FROM atlas_files WHERE industry_group=? ORDER BY uploaded_at ASC, id ASC",
                (group,),
            ).fetchall()
        files = []
        for row in rows:
            # 计数在写入时算好存进 summary_json：关系表一份几十 MB，
            # 每次列表都 json.loads 一遍会让接口卡 5 秒以上。
            try:
                summary = json.loads(row["summary_json"] or "{}")
            except ValueError:
                summary = {}
            files.append(
                {
                    "id": row["id"],
                    "fileName": row["file_name"],
                    "kind": row["file_kind"],
                    "size": row["file_size"],
                    "uploadedAt": row["uploaded_at"],
                    "companyCount": summary.get("companyCount", 0),
                    "relationCount": summary.get("relationCount", 0),
                    "capitalCount": summary.get("capitalCount", 0),
                    "projectCount": summary.get("projectCount", 0),
                    "biddingCount": summary.get("biddingCount", 0),
                    "bondCount": summary.get("bondCount", 0),
                    "marketingCount": summary.get("marketingCount", 0),
                }
            )
        return files

    def read_file_content(self, file_id):
        """取回 Excel 原件字节。返回 (file_name, content_bytes) 或 None。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT file_name, content FROM atlas_files WHERE id=?", (int(file_id),)
            ).fetchone()
        if not row:
            return None
        content = row["content"]
        return row["file_name"], bytes(content) if content is not None else b""

    def read_merged(self, industry_group, trim=False):
        """合并产业组内全部文件的数据源（后上传者覆盖先上传者）。

        返回与前端 readAtlasOverride 兼容的 payload：
        {version, industryId, fileName, uploadedAt, files, data, details}
        无任何文件时返回 None。

        trim=True：按展示口径裁剪后再返回（关系只留链内两端、详情不随包返回），
        前端首屏请求用这个模式 —— 关系表几十万行时整包可达上百 MB。
        """
        group = normalize_group(industry_group)
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, file_name, file_kind, file_size, uploaded_at, payload_json"
                " FROM atlas_files WHERE industry_group=? ORDER BY uploaded_at ASC, id ASC",
                (group,),
            ).fetchall()
        if not rows:
            # 没有任何文件：区分「从未上传」（None，前端用静态分片）与
            # 「上传过但已全删」（空数据，前端必须显示无数据）。
            cleared_at = self.cleared_state(group)
            if not cleared_at:
                return None
            return {
                "version": MERGED_VERSION,
                "industryId": group,
                "fileName": "",
                "uploadedAt": cleared_at,
                "files": [],
                "cleared": True,
                "data": {
                    "schemaVersion": 3,
                    "companies": [],
                    "relations": [],
                    "capitalEvents": [],
                    "projectEvents": [],
                    "biddingEvents": [],
                    "bondEvents": [],
                    "marketingRecords": [],
                    "warnings": [
                        "该产业链的上传文件已全部删除：当前没有企业、没有关系数据。"
                    ],
                },
                "details": {},
            }

        companies: dict = {}
        # 产业链骨架表给出的一级环节顺序（行业 / 序号 / 一级环节），
        # 企业信息表本身只有元素出现顺序，骨架表才是权威排序。
        chain_order: list = []
        # 骨架表给出的二级环节顺序：一级环节名 → 二级环节（按序号）。
        chain_sectors: dict = {}
        # 骨架表给出的三级环节结构（集成电路）：一级环节 → {二级环节: [三级环节]}。
        chain_tertiary: dict = {}
        relations: dict = {}
        capital_events: dict = {}
        project_events: dict = {}
        bidding_events: dict = {}
        bond_events: dict = {}
        marketing_records: dict = {}
        details: dict = {}
        latest_meta = {}
        # 环节清单（levels / atlasPalette）只存在于企业信息表的元信息里；
        # 关系表文件后到会把它们覆盖成空数组，导致图谱显示「0 个一级环节」。
        # 这里单独记住「最近一个带企业的文件」的元信息，优先采用。
        company_meta = {}
        warnings: list = []
        file_summaries = []
        # 缓存指纹：任一文件被覆盖/删除/改写 payload 都会变化。
        signature = tuple(
            (row["id"], row["uploaded_at"], len(row["payload_json"] or "")) for row in rows
        )
        trim = bool(trim)
        cached = self._merged_cache.get((group, trim))
        if cached and cached[0] == signature:
            return cached[1]
        for row in rows:
            payload = json.loads(row["payload_json"] or "{}")
            data = payload.get("data") or {}
            for company in data.get("companies") or []:
                key = str(company.get("id") or company.get("name") or "")
                if key:
                    companies[key] = company
            for label in data.get("chainOrder") or []:
                key = chain_label_key(label)
                if not key:
                    continue
                if any(chain_label_key(item) == key for item in chain_order):
                    continue
                chain_order.append(str(label))
            # 二级环节顺序同样以骨架表为准：同名一级环节内按首次出现的行序拼接。
            for chain, sectors in (data.get("chainSectors") or {}).items():
                key = chain_label_key(chain)
                if not key:
                    continue
                target_name = next(
                    (name for name in chain_sectors if chain_label_key(name) == key),
                    str(chain),
                )
                target = chain_sectors.setdefault(target_name, [])
                for sector in sectors or []:
                    sector_key = chain_label_key(sector)
                    if not sector_key:
                        continue
                    if any(chain_label_key(item) == sector_key for item in target):
                        continue
                    target.append(str(sector))
            merge_chain_tertiary(chain_tertiary, data.get("chainTertiary") or {})
            for relation in data.get("relations") or []:
                relations[relation_key(relation)] = relation
            for event in data.get("capitalEvents") or []:
                capital_events[capital_event_key(event)] = event
            for event in data.get("projectEvents") or []:
                project_events[project_event_key(event)] = event
            for event in data.get("biddingEvents") or []:
                bidding_events[bidding_event_key(event)] = event
            for event in data.get("bondEvents") or []:
                bond_events[bond_event_key(event)] = event
            for record in data.get("marketingRecords") or []:
                key = marketing_record_key(record)
                if key:
                    marketing_records[key] = record
            for company_id, detail in (payload.get("details") or {}).items():
                details[str(company_id)] = detail
            meta = data.get("meta") if isinstance(data.get("meta"), dict) else None
            if meta:
                latest_meta = meta
            else:
                # 前端解析结果是「扁平」结构（industry / counts / levels …），
                # 只把主体之外的元信息叠加起来，后续文件覆盖前面的。
                flat = {
                    key: value
                    for key, value in data.items()
                    if key not in (
                        "companies",
                        "relations",
                        "capitalEvents",
                        "projectEvents",
                        "biddingEvents",
                        "bondEvents",
                        "marketingRecords",
                        "warnings",
                        "meta",
                    )
                }
                if flat:
                    latest_meta = {**latest_meta, **flat}
            if data.get("companies"):
                company_meta = latest_meta
            for warning in data.get("warnings") or []:
                if warning not in warnings:
                    warnings.append(warning)
            file_summaries.append(
                {
                    "id": row["id"],
                    "fileName": row["file_name"],
                    "kind": row["file_kind"],
                    "size": row["file_size"],
                    "uploadedAt": row["uploaded_at"],
                    "companyCount": len(data.get("companies") or []),
                    "relationCount": len(data.get("relations") or []),
                    "capitalCount": len(data.get("capitalEvents") or []),
                    "projectCount": len(data.get("projectEvents") or []),
                    "biddingCount": len(data.get("biddingEvents") or []),
                    "bondCount": len(data.get("bondEvents") or []),
                    "marketingCount": len(data.get("marketingRecords") or []),
                }
            )

        merged = dict(company_meta or latest_meta)
        merged.setdefault(
            "schemaVersion", (company_meta or latest_meta).get("schemaVersion", 3)
        )
        merged["companies"] = list(companies.values())
        merged["relations"] = list(relations.values())
        merged["capitalEvents"] = list(capital_events.values())
        merged["projectEvents"] = list(project_events.values())
        merged["biddingEvents"] = list(bidding_events.values())
        merged["bondEvents"] = list(bond_events.values())
        merged["marketingRecords"] = list(marketing_records.values())
        # 事件挂到企业对象上：地图「资本市场波动 / 参与重大项目 / 招投标」筛选与详情卡
        # 直接读 company.capitalEvents / company.projectEvents / company.biddingEvents。
        attach_capital_events(merged["companies"], merged["capitalEvents"])
        attach_project_events(merged["companies"], merged["projectEvents"])
        attach_bidding_events(merged["companies"], merged["biddingEvents"])
        attach_bond_events(merged["companies"], merged["bondEvents"])
        # 营销状态挂到企业上：地图营销标签条 / 详情卡只认这份表，不再有演示事件。
        attach_marketing_states(merged["companies"], merged["marketingRecords"])
        if trim and merged["companies"]:
            # 地图只画两端都有点位的供销关系；股东 / 对外投资只要求锚点在链。
            company_names = {
                str(company.get("name") or "").strip() for company in merged["companies"]
            }
            kept = []
            for relation in merged["relations"]:
                source = str(relation.get("from") or "").strip()
                target = str(relation.get("to") or "").strip()
                kind = str(relation.get("relationType") or "")
                if kind == "股东":
                    keep = target in company_names
                elif kind == "对外投资":
                    keep = source in company_names
                else:
                    keep = source in company_names and target in company_names
                if keep:
                    kept.append(relation)
            merged["relations"] = kept
            # 招投标事件可达数万条：首屏只给每家企业最近 5 条（筛选/统计按企业
            # 命中口径不受影响；完整明细留在后端原件里，按需再取）。
            bid_limit = 5
            per_company: dict = {}
            trimmed_bids = []
            for event in merged["biddingEvents"]:
                key = str(event.get("creditCode") or event.get("name") or "").strip()
                count = per_company.get(key, 0)
                if count >= bid_limit:
                    continue
                per_company[key] = count + 1
                trimmed_bids.append(event)
            merged["biddingEvents"] = trimmed_bids
            for company in merged["companies"]:
                events = company.get("biddingEvents") or []
                if len(events) > bid_limit:
                    company["biddingEvents"] = events[:bid_limit]
            # 债券表是全市场口径（几千只）：首屏只留链内发行人的记录，
            # 未命中的发行人挂不到任何企业上，传过去只会白占带宽。
            trimmed_bonds = []
            per_company = {}
            for event in merged["bondEvents"]:
                name = str(event.get("name") or "").strip()
                if name not in company_names:
                    continue
                key = str(event.get("creditCode") or name).strip()
                count = per_company.get(key, 0)
                if count >= bid_limit:
                    continue
                per_company[key] = count + 1
                trimmed_bonds.append(event)
            merged["bondEvents"] = trimmed_bonds
            for company in merged["companies"]:
                events = company.get("bondEvents") or []
                if len(events) > bid_limit:
                    company["bondEvents"] = events[:bid_limit]
        merged["warnings"] = warnings or [
            "数据源由管理员上传 Excel 覆盖（后端合并多文件）"
        ]
        if not merged["companies"]:
            # 只删了企业信息表、关系表还在时：企业清空，关系因找不到端点也无法展示。
            note = "当前上传文件中没有企业信息表：企业与关系数据为空，请上传企业信息表。"
            if note not in merged["warnings"]:
                merged["warnings"].insert(0, note)

        # 纯关系表文件的 counts 会把总数写成 0，这里按合并后的实际数据重算。
        counts = dict(merged.get("counts") or {})
        listed = sum(
            1 for company in merged["companies"] if "上市企业" in (company.get("tags") or [])
        )
        counts["totalCompanies"] = len(merged["companies"])
        counts["listed"] = listed
        counts["ordinary"] = len(merged["companies"]) - listed
        counts["relationCount"] = len(merged["relations"])
        counts["capitalEventCount"] = len(merged["capitalEvents"])
        counts["capitalCompanyCount"] = len(
            {str(event.get("name") or "") for event in merged["capitalEvents"] if event.get("name")}
        )
        counts["projectEventCount"] = len(merged["projectEvents"])
        counts["projectCompanyCount"] = len(
            {str(event.get("name") or "") for event in merged["projectEvents"] if event.get("name")}
        )
        # 事件计数用 trim 前的全量口径：trim 只压缩首屏明细，不改变统计数字。
        counts["biddingEventCount"] = len(bidding_events)
        counts["biddingCompanyCount"] = len(
            [company for company in merged["companies"] if company.get("biddingEvents")]
        )
        counts["bondEventCount"] = len(bond_events)
        counts["bondCompanyCount"] = len(
            [company for company in merged["companies"] if company.get("bondEvents")]
        )
        counts["marketingRecordCount"] = len(merged["marketingRecords"])
        counts["marketingCompanyCount"] = len(
            [company for company in merged["companies"] if company.get("marketing")]
        )
        # 企业资质（高新技术 / 专精特新等）：逐项统计为「是」的企业数。
        qualification_counts = {key: 0 for key in QUALIFICATION_KEYS}
        qualified_companies = 0
        for company in merged["companies"]:
            flags = company.get("qualifications") or {}
            hit = False
            for key in QUALIFICATION_KEYS:
                if flags.get(key):
                    qualification_counts[key] += 1
                    hit = True
            if hit:
                qualified_companies += 1
        counts["qualificationCounts"] = qualification_counts
        counts["qualifiedCompanyCount"] = qualified_companies
        merged["counts"] = counts

        # 一级环节排序：骨架表存在时按它的序号重排 levels 与调色板；
        # 骨架表没列到的环节保持原有先后，排在后面。
        if chain_order:
            merged["chainOrder"] = chain_order
            merged["levels"] = order_by_chain_order(merged.get("levels") or [], chain_order)
            if merged.get("atlasPalette"):
                merged["atlasPalette"] = reorder_atlas_palette(
                    merged["atlasPalette"], chain_order
                )
        # 二级环节排序：骨架表有清单时，调色板（以及图谱展开）按它的行序排。
        if chain_sectors:
            merged["chainSectors"] = chain_sectors
            for item in merged.get("atlasPalette") or []:
                order = skeleton_sectors_for(item.get("label"), chain_sectors)
                if not order:
                    continue
                item["sectors"] = order_sectors_by_skeleton(item.get("sectors") or [], order)
                atlas = item.get("atlas")
                if isinstance(atlas, dict):
                    atlas["sectors"] = order_sectors_by_skeleton(
                        atlas.get("sectors") or [], order
                    )
        # 三级环节（集成电路）：结构挂在链条上，调色板里的节点清单按骨架顺序重排。
        if chain_tertiary:
            merged["chainTertiary"] = chain_tertiary
            for item in merged.get("atlasPalette") or []:
                order = skeleton_tertiary_for(item.get("label"), chain_tertiary)
                if not order:
                    continue
                for target in (item, item.get("atlas") if isinstance(item.get("atlas"), dict) else None):
                    if not target:
                        continue
                    nodes = target.get("tertiarySectors") or []
                    if nodes:
                        target["tertiarySectors"] = order_sectors_by_skeleton(nodes, order)

        names = [item["fileName"] for item in file_summaries]
        latest_at = max(item["uploadedAt"] for item in file_summaries)
        result = {
            "version": MERGED_VERSION,
            "industryId": group,
            "fileName": " + ".join(names),
            "uploadedAt": latest_at,
            "files": file_summaries,
            "cleared": False,
            "data": merged,
            # 详情（简介 / 主营业务 / 实控人 / 高管）体积大且前端另有归档，
            # trim 模式不随包返回，避免首屏传输上百 MB。
            "details": {} if trim else details,
        }
        with self._lock:
            self._merged_cache[(group, trim)] = (signature, result)
        return result

    def read_merged_by_file_id(self, file_id):
        """按文件行反查所属产业组，再返回该组合并数据（供上传响应引用）。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT industry_group FROM atlas_files WHERE id=?", (int(file_id),)
            ).fetchone()
        if not row:
            return None
        return self.read_merged(row["industry_group"])

    # ---- 链外供销关系（地图选中企业时展开） --------------------------------

    def _offchain_index(self, industry_group):
        """按「锚点企业在链、对端不在链」建索引并缓存。

        trim 包为了首屏体积把这类关系全裁掉了（算力 10 万行 → 3 千行），
        但选中企业时需要把它们画在点位周围，所以单独按产业组做一份精简索引：
        {企业名: [关系(只留地图要用的字段)]}，写操作时整体失效。
        """
        group = normalize_group(industry_group)
        cached = self._offchain_cache.get(group)
        if cached is not None:
            return cached
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload_json FROM atlas_files"
                " WHERE industry_group=? ORDER BY uploaded_at ASC, id ASC",
                (group,),
            ).fetchall()
        if not rows:
            return {}
        company_names: set = set()
        payloads = []
        for row in rows:
            data = (json.loads(row["payload_json"] or "{}").get("data") or {})
            payloads.append(data)
            for company in data.get("companies") or []:
                name = str(company.get("name") or "").strip()
                if name:
                    company_names.add(name)
        index: dict = {}
        for data in payloads:
            for relation in data.get("relations") or []:
                if str(relation.get("relationType") or "") not in ("客户", "供应商"):
                    continue
                source = str(relation.get("from") or "").strip()
                target = str(relation.get("to") or "").strip()
                if not source or not target:
                    continue
                anchor = peer = ""
                if source in company_names and target not in company_names:
                    anchor, peer = source, target
                elif target in company_names and source not in company_names:
                    anchor, peer = target, source
                else:
                    continue
                index.setdefault(anchor, []).append(
                    {
                        "id": relation.get("id"),
                        "from": source,
                        "to": target,
                        "relationType": relation.get("relationType"),
                        "relationLabel": relation.get("relationLabel") or "",
                        "source": relation.get("source") or "",
                        "sourceTable": relation.get("sourceTable") or "",
                        "relDate": relation.get("relDate") or "",
                        "depth": relation.get("depth"),
                        "peer": peer,
                    }
                )
        # 进程内缓存：任何写操作（上传 / 覆盖 / 删除）都会 clear，
        # 不必每次请求都读几十 MB 的 payload 算指纹（warm 请求 ~0.6s → 亚毫秒级）。
        with self._lock:
            self._offchain_cache[group] = index
        return index

    def offchain_relations(self, industry_group, company_name, limit=600):
        """某在链企业的链外供销关系（对端没有坐标，前端按固定半径环绕绘制）。

        返回 {"company", "relations": [...], "peerCount", "total", "truncated"}；
        企业不存在或没有链外对端时 relations 为空数组。
        """
        name = str(company_name or "").strip()
        if not name:
            return None
        index = self._offchain_index(industry_group)
        relations = index.get(name) or []
        peers = {item["peer"] for item in relations}
        limited = relations[: max(0, int(limit or 0))] if limit else relations
        return {
            "company": name,
            "relations": limited,
            "peerCount": len(peers),
            "total": len(relations),
            "truncated": len(limited) < len(relations),
        }

    def group_stats(self):
        """各产业组的文件与企业总数（/api/health 用）。结果按写操作失效缓存。

        企业数取 summary_json 里写入时算好的值：健康检查每 1.5 秒被前端探一次，
        若在这里 json.loads 全部 payload（关系表一份几十 MB），会把整个数据服务
        串行卡住数秒，健康探测超时后前端就误判「数据服务未连接」。
        """
        with self._lock:
            if self._stats_cache is not None:
                return self._stats_cache
            rows = self._conn.execute(
                "SELECT industry_group, file_size, summary_json FROM atlas_files"
            ).fetchall()
        stats: dict = {}
        for row in rows:
            group = normalize_group(row["industry_group"])
            entry = stats.setdefault(group, {"files": 0, "companies": 0, "bytes": 0})
            entry["files"] += 1
            entry["bytes"] += row["file_size"] or 0
            try:
                summary = json.loads(row["summary_json"] or "{}")
            except ValueError:
                summary = {}
            entry["companies"] += int(summary.get("companyCount") or 0)
        with self._lock:
            self._stats_cache = stats
        return stats
