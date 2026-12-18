"""产业图谱数据包的后端落库存储层（SQLite，纯标准库）。

覆盖口径（按数据包）：
- 一个产业组只保留一个已导入的数据包：新包上传时先原子清掉旧包再写入，
  不做「多文件叠加」——避免新旧两套表混在一起；
- (industry_group, file_name) 仍保持唯一，兼容早期按单张 Excel 落库的历史数据；
- 合并读取按 uploaded_at 升序逐文件叠加：企业按 id、关系按
  from|to|type|来源表|日期、详情按 company_id，后上传者覆盖先上传者；
- 删除是永久的：删除数据包即清空该产业组全部上传数据，没有回收站；
- 删除后写入「已清空」标记：此后合并读取返回空数据（企业/关系均为空），
  而不是 None（None 表示从未上传、前端回落到内置静态分片）。「恢复默认数据」
  走 delete_group(cleared=False)，会连标记一起清掉。
- 数据包（ZIP）原件以 BLOB 存库，可随时取回重新解析。
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import sqlite3
import threading
from datetime import datetime, timezone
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
CREATE TABLE IF NOT EXISTS atlas_offchain (
  industry_group TEXT NOT NULL,
  anchor TEXT NOT NULL,
  relations_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (industry_group, anchor)
);
"""

# 重型内存任务全局串行锁：数据包冷构建、链外索引生成、ZIP 解析落库共用。
# 这些操作单次可能占用数百 MB 内存，2GB 机器上并发执行会直接 OOM。
HEAVY_MEMORY_LOCK = threading.Lock()

# 早期版本的回收站表：功能已整体移除，启动时把遗留表删掉（数据按新口径不再保留）。
LEGACY_TRASH_TABLE = "atlas_deleted_files"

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
    """从解析数据里取规模：(企业数, 记录总数)。记录总数 = 企业 + 关系 + 各类事件。

    解析失败一律返回 (0, 0)，不让一条脏数据把统计整体带崩。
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
        # 营销日志：企业营销信息表的自由文本，详情卡「营销状态」区块原样展示；
        # 旧表没有该列时为空串。
        "log": str(record.get("log") or "").strip(),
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


def collect_offchain_parts(data, company_names, parts_by_anchor):
    """收集某份 data 里的链外供销关系（锚点在链、对端不在链）。

    每条关系先序列化成紧凑 JSON 字符串再按锚点聚合，内存占用远低于保留
    完整的 Python dict 列表（储能约 17 万条链外关系，约 34 MB 字符串）。
    """
    for relation in data.get("relations") or []:
        if str(relation.get("relationType") or "") not in ("客户", "供应商"):
            continue
        source = str(relation.get("from") or "").strip()
        target = str(relation.get("to") or "").strip()
        if not source or not target:
            continue
        if source in company_names and target not in company_names:
            anchor, peer = source, target
        elif target in company_names and source not in company_names:
            anchor, peer = target, source
        else:
            continue
        compact = {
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
        parts_by_anchor.setdefault(anchor, []).append(
            json.dumps(compact, ensure_ascii=False, separators=(",", ":"))
        )


def build_offchain_rows(payload):
    """由已解析的 payload 生成链外关系索引落库行 [(anchor, relations_json), ...]。

    在上传落库前调用：趁 payload 还在内存里一次算好，之后选中企业只查一行，
    不用重新解析上百 MB 的 payload，也不再需要常驻内存的大索引。
    """
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return []
    company_names = {
        str(company.get("name") or "").strip()
        for company in data.get("companies") or []
        if str(company.get("name") or "").strip()
    }
    parts_by_anchor: dict = {}
    collect_offchain_parts(data, company_names, parts_by_anchor)
    return [
        (anchor, "[" + ",".join(parts) + "]")
        for anchor, parts in parts_by_anchor.items()
        if parts
    ]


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
        self._write_lock = threading.RLock()
        self._conn = sqlite3.connect(str(self._path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA busy_timeout=5000")
        self._conn.executescript(SCHEMA)
        self._conn.commit()
        # 合并结果不再常驻内存：储能单个 trim 包反序列化后可达数百 MB，
        # 多人并发时每个产业组各留一份会直接挤爆 2GB 内存（由 HTTP 层缓存
        # gzip 字节，原始对象用完即弃）。这里只保留轻量索引类缓存。
        # 链外供销关系索引落库（见 offchain_relations），不再常驻进程内存。
        # 分组统计缓存：/api/health 每次都要报企业数，若每次 json.loads 全部
        # payload（关系表几十 MB）要 2s 以上，前端 1.5s 健康探测会误判「未连接」。
        self._stats_cache = None
        # 数据修订号：任何写入 / 删除后递增。HTTP 层把它拼进 ETag，
        # 保证「只改了 payload、元数据没变」的上传也能让浏览器缓存失效。
        self._revision = 0
        # 写操作完成后通知外部（HTTP 层据此清理已序列化字节缓存）。
        self._invalidate_hooks: list = []
        self._migrate_group_keys()
        self._migrate_file_summary()
        self._drop_legacy_trash()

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

    def _drop_legacy_trash(self) -> None:
        """删除早期版本遗留的回收站表。

        回收站功能已整体移除（删除即永久删除），旧库里的这张表只会占空间，
        启动时直接丢掉；里面的记录按新口径不再保留、也不可恢复。
        """
        with self._lock:
            try:
                exists = self._conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                    (LEGACY_TRASH_TABLE,),
                ).fetchone()
                if not exists:
                    return
                self._conn.execute("DROP TABLE IF EXISTS atlas_deleted_files")
                self._conn.commit()
                print(f"[atlas_store] 已移除遗留回收站表 {LEGACY_TRASH_TABLE}（删除改为永久删除）")
            except Exception as failure:  # noqa: BLE001 —— 清理失败不应阻断服务启动
                print(f"[atlas_store] 移除遗留回收站表失败：{failure}")


    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ---- 连接管理 ---------------------------------------------------------

    @contextlib.contextmanager
    def _write_connection(self):
        """写操作专用连接：独立于读连接，配合 WAL 使「上传大量数据落库」期间
        读请求（health / 文件清单 / 静态数据缓存命中）仍能及时返回。

        所有写事务串行执行（SQLite 本身也只允许一个写事务）。
        """
        with self._write_lock:
            conn = sqlite3.connect(
                str(self._path), timeout=30, isolation_level=None, check_same_thread=False
            )
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA busy_timeout=15000")
            conn.execute("PRAGMA synchronous=NORMAL")
            try:
                yield conn
            finally:
                try:
                    conn.close()
                except Exception:  # noqa: BLE001
                    pass

    def _open_read_conn(self):
        """独立的只读连接：WAL 模式下可与写事务并发，用于读取大 payload。"""
        conn = sqlite3.connect(str(self._path), timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    def _iter_payload_rows(self, industry_group):
        """流式逐行读取某产业组的文件行（含 payload_json）。

        不持有 self._lock、不一次性 fetchall：解析上百 MB 的 payload 时不会
        卡住 health / 列表等小请求，也不会同时把多份大字符串留在内存里。
        """
        conn = self._open_read_conn()
        try:
            cursor = conn.execute(
                "SELECT id, file_name, file_kind, file_size, uploaded_at, payload_json"
                " FROM atlas_files WHERE industry_group=? ORDER BY uploaded_at ASC, id ASC",
                (industry_group,),
            )
            for row in cursor:
                yield row
        finally:
            conn.close()

    def add_invalidator(self, callback) -> None:
        """注册写操作后的回调（参数为受影响的产业组 id，未知时为 None）。"""
        with self._lock:
            self._invalidate_hooks.append(callback)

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
        summary_json = json.dumps(payload_summary_from_dict(payload or {}), ensure_ascii=False)
        content_sha = hashlib.sha256(blob).hexdigest()
        with self._write_connection() as conn:
            cur = conn.cursor()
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
                        content_sha,
                        utc_now(),
                        sqlite3.Binary(blob),
                        payload_json,
                        summary_json,
                    ),
                )
                file_id = cur.lastrowid
                # 有文件重新进来 → 取消「已清空」标记，恢复上传数据源语义。
                cur.execute(
                    "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
                )
                # 数据变了，旧的链外关系索引不再可信（下次按需重建）。
                cur.execute("DELETE FROM atlas_offchain WHERE industry_group=?", (group,))
                conn.execute("COMMIT")
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        self._invalidate(group)
        return file_id

    def write_payload(self, file_id, payload):
        """单独更新某文件的解析结果（整包覆盖）。返回是否命中文件。"""
        payload_json = json.dumps(payload or {}, ensure_ascii=False)
        summary_json = json.dumps(payload_summary_from_dict(payload or {}), ensure_ascii=False)
        with self._write_connection() as conn:
            cur = conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                row = cur.execute(
                    "SELECT industry_group FROM atlas_files WHERE id=?", (int(file_id),)
                ).fetchone()
                if not row:
                    conn.execute("ROLLBACK")
                    return False
                cur.execute(
                    "UPDATE atlas_files SET payload_json=?, summary_json=? WHERE id=?",
                    (payload_json, summary_json, int(file_id)),
                )
                cur.execute(
                    "DELETE FROM atlas_offchain WHERE industry_group=?", (row["industry_group"],)
                )
                conn.execute("COMMIT")
                group = row["industry_group"]
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        self._invalidate(group)
        return True

    def file_group(self, file_id):
        """反查文件所属产业组；文件不存在返回 None。"""
        with self._lock:
            row = self._conn.execute(
                "SELECT industry_group FROM atlas_files WHERE id=?", (int(file_id),)
            ).fetchone()
        return row["industry_group"] if row else None

    def delete_file(self, file_id):
        """永久删除单个文件（不回收站、不可恢复）。返回删除信息或 None。

        该文件的贡献（企业/关系/详情）随合并读取一起消失；若删完后该产业组
        一份不剩，写入「已清空」标记，让前端拿到空数据而不是回落内置分片。
        """
        with self._write_connection() as conn:
            row = conn.execute(
                "SELECT file_name, industry_group FROM atlas_files WHERE id=?",
                (int(file_id),),
            ).fetchone()
            if not row:
                return None
            group = row["industry_group"]
            cur = conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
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
                cur.execute("DELETE FROM atlas_offchain WHERE industry_group=?", (group,))
                conn.execute("COMMIT")
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        self._invalidate(group)
        return {
            "fileName": row["file_name"],
            "industryGroup": group,
            "remaining": remaining,
        }

    def _invalidate(self, group=None):
        """写入/删除后统一失效缓存，并递增数据修订号。"""
        with self._lock:
            self._revision += 1
            self._stats_cache = None
        for callback in list(self._invalidate_hooks):
            try:
                callback(group)
            except Exception:  # noqa: BLE001 —— 缓存清理失败不应影响写入结果
                pass

    @property
    def revision(self):
        """数据修订号：进程内单调递增，供 HTTP ETag 使用。"""
        return self._revision

    def delete_group(self, industry_group, cleared=True):
        """清空整个产业组的上传数据（永久删除，不回收站）。返回删除的文件数。

        cleared=True（默认）：写入「已清空」标记 —— 删除数据包后前台就是「没有
        数据」，不回落到内置静态分片；cleared=False 用于「恢复系统内置数据」，
        连标记一起清掉，合并读取变回 None。
        """
        group = normalize_group(industry_group)
        with self._write_connection() as conn:
            cur = conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                removed = cur.execute(
                    "SELECT COUNT(*) FROM atlas_files WHERE industry_group=?", (group,)
                ).fetchone()[0]
                cur.execute("DELETE FROM atlas_files WHERE industry_group=?", (group,))
                if cleared:
                    cur.execute(
                        "INSERT OR REPLACE INTO atlas_group_state"
                        "(industry_group, cleared_at, cleared_files) VALUES(?,?,?)",
                        (group, utc_now(), removed),
                    )
                else:
                    cur.execute(
                        "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
                    )
                cur.execute("DELETE FROM atlas_offchain WHERE industry_group=?", (group,))
                conn.execute("COMMIT")
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        self._invalidate(group)
        return removed

    def replace_group(
        self,
        industry_group,
        file_name,
        file_kind,
        content,
        payload=None,
        payload_json=None,
        summary=None,
        offchain_rows=None,
    ):
        """用一个新数据包整包替换该产业组的全部上传数据（单事务，原子替换）。

        导入新的 ZIP 时调用：旧包（含历史遗留的单表 Excel）连同原件与解析结果
        一次性清空，随后写入新包。期间不会出现「新旧两套表混在一起」。
        返回 {"fileId", "replaced"}（replaced 是被清掉的旧文件数）。

        内存优化：调用方可先算好 payload_json / summary / offchain_rows 并释放
        payload 对象，避免「解析对象 + JSON 字符串 + 索引」同时驻留（见 service）。
        """
        group = normalize_group(industry_group)
        name = str(file_name or "").strip() or "未命名数据包"
        blob = bytes(content or b"")
        if payload_json is None:
            payload_json = json.dumps(payload or {}, ensure_ascii=False)
        if summary is None:
            summary = payload_summary_from_dict(payload or {})
        summary_json = json.dumps(summary, ensure_ascii=False)
        if offchain_rows is None:
            offchain_rows = build_offchain_rows(payload or {})
        content_sha = hashlib.sha256(blob).hexdigest()
        with self._write_connection() as conn:
            cur = conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                replaced = cur.execute(
                    "SELECT COUNT(*) FROM atlas_files WHERE industry_group=?", (group,)
                ).fetchone()[0]
                cur.execute("DELETE FROM atlas_files WHERE industry_group=?", (group,))
                cur.execute(
                    "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
                )
                cur.execute(
                    "INSERT INTO atlas_files(industry_group, file_name, file_kind, file_size,"
                    " content_sha256, uploaded_at, content, payload_json, summary_json)"
                    " VALUES(?,?,?,?,?,?,?,?,?)",
                    (
                        group,
                        name,
                        str(file_kind or ""),
                        len(blob),
                        content_sha,
                        utc_now(),
                        sqlite3.Binary(blob),
                        payload_json,
                        summary_json,
                    ),
                )
                file_id = cur.lastrowid
                # 链外关系索引随数据包一起落库：之后选中企业只查一行（几十 KB），
                # 不用在请求时重新解析上百 MB 的 payload。
                cur.execute("DELETE FROM atlas_offchain WHERE industry_group=?", (group,))
                if offchain_rows:
                    cur.executemany(
                        "INSERT OR REPLACE INTO atlas_offchain"
                        "(industry_group, anchor, relations_json) VALUES(?,?,?)",
                        ((group, anchor, text) for anchor, text in offchain_rows),
                    )
                else:
                    # 哨兵行：表示该组索引已生成（只是没有链外关系），避免每次请求重算。
                    cur.execute(
                        "INSERT OR REPLACE INTO atlas_offchain"
                        "(industry_group, anchor, relations_json) VALUES(?,?,?)",
                        (group, "", "[]"),
                    )
                conn.execute("COMMIT")
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
        self._invalidate(group)
        return {"fileId": file_id, "replaced": replaced}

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

    def group_meta(self, industry_group):
        """轻量读取产业组元数据（不触碰 payload_json），用于 ETag / 存在性判断。

        返回 None 表示从未上传；返回 {"industryId", "files", "cleared",
        "clearedAt", "uploadedAt", "version"}，字段口径与 read_merged 的返回一致。
        """
        group = normalize_group(industry_group)
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, file_name, file_kind, file_size, uploaded_at"
                " FROM atlas_files WHERE industry_group=? ORDER BY uploaded_at ASC, id ASC",
                (group,),
            ).fetchall()
            state = None
            if not rows:
                state = self._conn.execute(
                    "SELECT cleared_at FROM atlas_group_state WHERE industry_group=?",
                    (group,),
                ).fetchone()
        if not rows and not state:
            return None
        files = [
            {
                "id": row["id"],
                "fileName": row["file_name"],
                "kind": row["file_kind"],
                "size": row["file_size"],
                "uploadedAt": row["uploaded_at"],
            }
            for row in rows
        ]
        cleared_at = state["cleared_at"] if state else ""
        return {
            "version": MERGED_VERSION,
            "industryId": group,
            "files": files,
            "cleared": bool(state),
            "clearedAt": cleared_at,
            "uploadedAt": max((item["uploadedAt"] for item in files), default=cleared_at),
        }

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
        # 只查元数据：payload_json 合计可达数百 MB，缓存命中时也没必要为算指纹把
        # 264 MB 的 blob 全读一遍（储能单次约 1~2 秒，占满首屏等待）。
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, file_name, file_kind, file_size, uploaded_at"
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
        trim = bool(trim)
        # 不缓存合并结果对象（单个 trim 包可达数百 MB）：流式逐文件读取解析，
        # 用完即释放；序列化字节由 HTTP 层的 gzip 缓存复用。
        for row in self._iter_payload_rows(group):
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
            if not trim:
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
            # payload 里的企业 / 关系对象已被 merged 引用；外层 dict 及时释放，
            # 避免多文件场景下上一份大 payload 仍驻留内存。
            payload = None
            data = None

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

    def _offchain_row(self, group, anchor):
        with self._lock:
            row = self._conn.execute(
                "SELECT relations_json FROM atlas_offchain WHERE industry_group=? AND anchor=?",
                (group, anchor),
            ).fetchone()
        return row["relations_json"] if row else None

    def _build_offchain_rows_from_db(self, group):
        """从库里已有 payload 构建链外关系索引行（仅供升级前的旧数据补建）。"""
        with self._lock:
            row_count = self._conn.execute(
                "SELECT COUNT(*) FROM atlas_files WHERE industry_group=?", (group,)
            ).fetchone()[0]
        parts_by_anchor: dict = {}
        if row_count <= 1:
            for row in self._iter_payload_rows(group):
                data = json.loads(row["payload_json"] or "{}").get("data") or {}
                names = {
                    str(company.get("name") or "").strip()
                    for company in data.get("companies") or []
                    if str(company.get("name") or "").strip()
                }
                collect_offchain_parts(data, names, parts_by_anchor)
                data = None
        else:
            names: set = set()
            for row in self._iter_payload_rows(group):
                data = json.loads(row["payload_json"] or "{}").get("data") or {}
                names.update(
                    str(company.get("name") or "").strip()
                    for company in data.get("companies") or []
                    if str(company.get("name") or "").strip()
                )
                data = None
            for row in self._iter_payload_rows(group):
                data = json.loads(row["payload_json"] or "{}").get("data") or {}
                collect_offchain_parts(data, names, parts_by_anchor)
                data = None
        return [
            (anchor, "[" + ",".join(parts) + "]")
            for anchor, parts in parts_by_anchor.items()
            if parts
        ]

    def _ensure_offchain_index(self, industry_group):
        """旧库按需生成链外关系索引并落表（新上传的数据包已在落库时生成）。"""
        group = normalize_group(industry_group)
        with HEAVY_MEMORY_LOCK:
            with self._lock:
                if self._conn.execute(
                    "SELECT 1 FROM atlas_offchain WHERE industry_group=? LIMIT 1", (group,)
                ).fetchone():
                    return True
                has_files = self._conn.execute(
                    "SELECT 1 FROM atlas_files WHERE industry_group=? LIMIT 1", (group,)
                ).fetchone()
            if not has_files:
                return False
            rows = self._build_offchain_rows_from_db(group)
            with self._write_connection() as conn:
                cur = conn.cursor()
                try:
                    cur.execute("BEGIN IMMEDIATE")
                    cur.execute("DELETE FROM atlas_offchain WHERE industry_group=?", (group,))
                    if rows:
                        cur.executemany(
                            "INSERT OR REPLACE INTO atlas_offchain"
                            "(industry_group, anchor, relations_json) VALUES(?,?,?)",
                            ((group, anchor, text) for anchor, text in rows),
                        )
                    else:
                        cur.execute(
                            "INSERT OR REPLACE INTO atlas_offchain"
                            "(industry_group, anchor, relations_json) VALUES(?,?,?)",
                            (group, "", "[]"),
                        )
                    conn.execute("COMMIT")
                except Exception:
                    if conn.in_transaction:
                        conn.execute("ROLLBACK")
                    raise
            return True

    def offchain_relations(self, industry_group, company_name, limit=600):
        """某在链企业的链外供销关系（对端没有坐标，前端按固定半径环绕绘制）。

        返回 {"company", "relations": [...], "peerCount", "total", "truncated"}；
        企业不存在或没有链外对端时 relations 为空数组。
        索引按企业分行落库，每次只读一行（几十 KB），无需常驻大内存。
        """
        name = str(company_name or "").strip()
        if not name:
            return None
        group = normalize_group(industry_group)
        text = self._offchain_row(group, name)
        if text is None and self._ensure_offchain_index(group):
            text = self._offchain_row(group, name)
        relations = json.loads(text) if text else []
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
