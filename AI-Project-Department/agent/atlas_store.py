"""管理员上传 Excel 的后端落库存储层（SQLite，纯标准库）。

覆盖口径（按文件）：
- (industry_group, file_name) 唯一，同名文件再次上传时整包替换
  （原件 + 解析数据级联删除重建），不同名文件互不影响；
- 合并读取按 uploaded_at 升序逐文件叠加：企业按 id、关系按
  from|to|type|来源表|日期、详情按 company_id，后上传者覆盖先上传者；
- 删除单个文件后，该文件的贡献在整个合并结果中立即消失；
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
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_atlas_files_group_name
  ON atlas_files(industry_group, file_name);
CREATE TABLE IF NOT EXISTS atlas_group_state (
  industry_group TEXT PRIMARY KEY,
  cleared_at TEXT NOT NULL DEFAULT '',
  cleared_files INTEGER NOT NULL DEFAULT 0
);
"""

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


# 营销状态档位（与前端 marketingModel.js 的 MARKETING_STATUS_ORDER 一致）。
MARKETING_REACH_ORDER = ["marketing", "account", "deposit", "loan", "fee"]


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
        "depositLevel": str(record.get("depositLevel") or ""),
        "loanLevel": str(record.get("loanLevel") or ""),
        "feeLevel": str(record.get("feeLevel") or ""),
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
        # 分组统计缓存：/api/health 每次都要报企业数，若每次 json.loads 全部
        # payload（关系表几十 MB）要 2s 以上，前端 1.5s 健康探测会误判「未连接」。
        self._stats_cache = None
        self._migrate_group_keys()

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
                    " content_sha256, uploaded_at, content, payload_json)"
                    " VALUES(?,?,?,?,?,?,?,?)",
                    (
                        group,
                        name,
                        str(file_kind or ""),
                        len(blob),
                        hashlib.sha256(blob).hexdigest(),
                        utc_now(),
                        sqlite3.Binary(blob),
                        payload_json,
                    ),
                )
                file_id = cur.lastrowid
                # 有文件重新进来 → 取消「已清空」标记，恢复上传数据源语义。
                cur.execute(
                    "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
                )
                self._conn.commit()
                self._merged_cache.clear()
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
                "UPDATE atlas_files SET payload_json=? WHERE id=?",
                (payload_json, int(file_id)),
            )
            self._conn.commit()
            self._merged_cache.clear()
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
        """删除单个文件（含原件与解析数据）。返回是否命中。

        该文件的贡献（企业/关系/详情）会随合并读取一起消失；若删完后
        该产业组一份不剩，写入「已清空」标记，让前端拿到空数据而不是
        回落到内置静态分片。
        """
        with self._lock:
            row = self._conn.execute(
                "SELECT industry_group FROM atlas_files WHERE id=?", (int(file_id),)
            ).fetchone()
            if not row:
                return False
            group = row["industry_group"]
            self._conn.execute("DELETE FROM atlas_files WHERE id=?", (int(file_id),))
            remaining = self._conn.execute(
                "SELECT COUNT(*) FROM atlas_files WHERE industry_group=?", (group,)
            ).fetchone()[0]
            if remaining == 0:
                self._conn.execute(
                    "INSERT OR REPLACE INTO atlas_group_state"
                    "(industry_group, cleared_at, cleared_files) VALUES(?,?,?)",
                    (group, utc_now(), 0),
                )
            self._conn.commit()
            self._merged_cache.clear()
            self._stats_cache = None
            return True

    def delete_group(self, industry_group):
        """删除整个产业组的上传数据（恢复默认数据源）。返回删除的文件数。

        同时清掉「已清空」标记 —— 恢复默认后应回到内置静态分片，
        而不是继续显示空数据。
        """
        group = normalize_group(industry_group)
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM atlas_files WHERE industry_group=?", (group,)
            )
            self._conn.execute(
                "DELETE FROM atlas_group_state WHERE industry_group=?", (group,)
            )
            self._conn.commit()
            self._merged_cache.clear()
            self._stats_cache = None
            return cur.rowcount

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
                "SELECT id, file_name, file_kind, file_size, uploaded_at, payload_json"
                " FROM atlas_files WHERE industry_group=? ORDER BY uploaded_at ASC, id ASC",
                (group,),
            ).fetchall()
        files = []
        for row in rows:
            payload = json.loads(row["payload_json"] or "{}")
            data = payload.get("data") or {}
            files.append(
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
                    "marketingCount": len(data.get("marketingRecords") or []),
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
                    "marketingRecords": [],
                    "warnings": [
                        "该产业链的上传文件已全部删除：当前没有企业、没有关系数据。"
                    ],
                },
                "details": {},
            }

        companies: dict = {}
        relations: dict = {}
        capital_events: dict = {}
        project_events: dict = {}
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
            for relation in data.get("relations") or []:
                relations[relation_key(relation)] = relation
            for event in data.get("capitalEvents") or []:
                capital_events[capital_event_key(event)] = event
            for event in data.get("projectEvents") or []:
                project_events[project_event_key(event)] = event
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
        merged["marketingRecords"] = list(marketing_records.values())
        # 事件挂到企业对象上：地图「资本市场波动 / 参与重大项目」筛选与详情卡
        # 直接读 company.capitalEvents / company.projectEvents。
        attach_capital_events(merged["companies"], merged["capitalEvents"])
        attach_project_events(merged["companies"], merged["projectEvents"])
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

    def group_stats(self):
        """各产业组的文件与企业总数（/api/health 用）。结果按写操作失效缓存。"""
        with self._lock:
            if self._stats_cache is not None:
                return self._stats_cache
            rows = self._conn.execute(
                "SELECT industry_group, file_name, file_size, payload_json FROM atlas_files"
            ).fetchall()
        stats: dict = {}
        for row in rows:
            group = normalize_group(row["industry_group"])
            entry = stats.setdefault(group, {"files": 0, "companies": 0, "bytes": 0})
            entry["files"] += 1
            entry["bytes"] += row["file_size"] or 0
            payload = json.loads(row["payload_json"] or "{}")
            entry["companies"] += len((payload.get("data") or {}).get("companies") or [])
        with self._lock:
            self._stats_cache = stats
        return stats
