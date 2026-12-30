"""地图点位与详情索引（SQLite map.db，纯标准库）。

首屏地图只下发「精简点位」：企业坐标、链路配色、筛选所需字段，以及只带
id / from / to / relationType 的精简关系（供产业图谱算连线数量）。企业简介、
主营业务、股东、高管、招投标明细、完整关系这些地图细节不再随首屏下发，
改为放大到一定层级后按视野（bbox）查询 map_companies / map_relations 获取，
选中企业时再按企业 id 查询单家详情。

索引是 atlas.db 的派生物：按「文件指纹 + 修订号」签名懒构建，上传 / 删除后
签名变化，下一次请求自动重建；不需要额外的写路径钩子。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from atlas_store import HEAVY_MEMORY_LOCK, normalize_group

SCHEMA_VERSION = 1

# 点位记录只保留地图 / 图谱 / 筛选真正读到的字段（大文本与明细列表走详情接口）。
SLIM_COMPANY_FIELDS = (
    "id",
    "name",
    "normalizedName",
    "companyType",
    "tags",
    "primaryIndustry",
    "industry",
    "chain",
    "level1",
    "level2",
    "secondaryIndustry",
    "sector",
    "secondarySector",
    "tertiarySector",
    "classifications",
    "classificationStatus",
    "classificationMethod",
    "mapDisplay",
    "tier",
    "tierLabel",
    "qualifications",
    "region",
    "location",
    "locationStatus",
    "address",
    "coreTechnology",
    "marketing",
    "projectEvents",
    "bondEvents",
    "capitalEvents",
)

# 精简关系不带金额、持股比例、日期、来源等明细（完整字段走详情接口）。
SLIM_RELATION_FIELDS = ("id", "from", "to", "relationType")

# 这些顶层字段不进入点位元信息（企业列表与关系走索引表，其余明细走详情接口）。
_HEAVY_DATA_KEYS = (
    "companies",
    "relations",
    "capitalEvents",
    "projectEvents",
    "biddingEvents",
    "bondEvents",
    "marketingRecords",
    "details",
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS map_index_meta (
  industry_group TEXT PRIMARY KEY,
  signature TEXT NOT NULL,
  built_at TEXT NOT NULL,
  company_count INTEGER NOT NULL DEFAULT 0,
  relation_count INTEGER NOT NULL DEFAULT 0,
  cleared INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS map_companies (
  industry_group TEXT NOT NULL,
  company_id TEXT NOT NULL,
  name TEXT NOT NULL,
  norm_name TEXT NOT NULL,
  lng REAL,
  lat REAL,
  slim_json TEXT NOT NULL,
  full_json TEXT NOT NULL,
  PRIMARY KEY (industry_group, company_id)
);
CREATE INDEX IF NOT EXISTS ix_map_companies_geo
  ON map_companies(industry_group, lng, lat);
CREATE INDEX IF NOT EXISTS ix_map_companies_name
  ON map_companies(industry_group, norm_name);
CREATE TABLE IF NOT EXISTS map_relations (
  industry_group TEXT NOT NULL,
  relation_key TEXT NOT NULL,
  from_norm TEXT NOT NULL,
  to_norm TEXT NOT NULL,
  slim_json TEXT NOT NULL,
  full_json TEXT NOT NULL,
  PRIMARY KEY (industry_group, relation_key)
);
CREATE INDEX IF NOT EXISTS ix_map_relations_from
  ON map_relations(industry_group, from_norm);
CREATE INDEX IF NOT EXISTS ix_map_relations_to
  ON map_relations(industry_group, to_norm);
"""

# 与前端 shared/text.js 的 normalize 同口径（去括号 / 空白 / 间隔点，转小写）。
_NAME_STRIP = str.maketrans("", "", "（）() \t\r\n·.。、“”‘’")

_POINTS_VERSION = 3
_DEFAULT_DETAIL_LIMIT = 800
_DEFAULT_RELATION_LIMIT = 6000
_COMPANY_RELATION_LIMIT = 12000
_RELATION_QUERY_CHUNK = 300


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def normalize_name(value) -> str:
    return str(value or "").translate(_NAME_STRIP).lower()


def _to_float(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number and abs(number) != float("inf") else None


def _dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def slim_company(company: dict) -> dict:
    """企业记录 → 地图点位精简记录：保留落图 / 筛选字段，招投标明细折成计数。"""
    record = {field: company[field] for field in SLIM_COMPANY_FIELDS if field in company}
    bids = company.get("biddingEvents")
    record["biddingCount"] = len(bids) if isinstance(bids, list) else 0
    return record


def slim_relation(relation: dict) -> dict:
    return {
        "id": relation.get("id") or "",
        "from": relation.get("from") or "",
        "to": relation.get("to") or "",
        "relationType": relation.get("relationType") or "",
    }


def _relation_rows(group: str, relations: list) -> list:
    rows = []
    for index, relation in enumerate(relations):
        if not isinstance(relation, dict):
            continue
        source = str(relation.get("from") or "").strip()
        target = str(relation.get("to") or "").strip()
        if not source or not target:
            continue
        relation_id = str(relation.get("id") or "").strip()
        if not relation_id:
            # 没有 id 的关系补一个稳定 id：点位精简关系与详情完整关系共用同一个
            # id，前端按 id 用完整关系覆盖精简关系，不会出现重复边。
            seed = f"{source}|{target}|{relation.get('relationType') or ''}|{index}"
            relation_id = "rel-" + hashlib.md5(seed.encode("utf-8")).hexdigest()[:16]
            relation = {**relation, "id": relation_id}
        rows.append(
            (
                group,
                relation_id,
                normalize_name(source),
                normalize_name(target),
                _dumps(slim_relation(relation)),
                _dumps(relation),
            )
        )
    return rows


class MapStore:
    """地图点位 / 详情的 SQLite 索引与按视野查询。"""

    def __init__(self, atlas_store, db_path):
        self.atlas_store = atlas_store
        self.path = Path(db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.execute("PRAGMA busy_timeout=5000")
        self._conn.executescript(_SCHEMA)
        self._conn.commit()
        # 最近一次构建的点位响应（单个产业组约几 MB），避免每次首屏都重新读表反序列化。
        self._points_cache = None

    def close(self):
        with self._lock:
            self._conn.close()

    # ---- 构建 -------------------------------------------------------------

    def _signature(self, group: str):
        meta = self.atlas_store.group_meta(group)
        if meta is None:
            return None, None
        seed = {
            "files": [
                [item.get("id"), item.get("uploadedAt"), item.get("size")]
                for item in (meta.get("files") or [])
            ],
            "version": meta.get("version"),
            "uploadedAt": meta.get("uploadedAt"),
            "cleared": bool(meta.get("cleared")),
            "revision": getattr(self.atlas_store, "revision", 0),
        }
        digest = hashlib.md5(
            json.dumps(seed, ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
        return digest, meta

    def ensure_built(self, industry_group: str):
        """确保索引与 atlas 数据同版本；返回签名，从未上传返回 None。"""
        group = normalize_group(industry_group)
        signature, meta = self._signature(group)
        if meta is None:
            return None
        with self._lock:
            row = self._conn.execute(
                "SELECT signature FROM map_index_meta WHERE industry_group=?", (group,)
            ).fetchone()
        if row and row["signature"] == signature:
            return signature
        with HEAVY_MEMORY_LOCK:
            with self._lock:
                row = self._conn.execute(
                    "SELECT signature FROM map_index_meta WHERE industry_group=?", (group,)
                ).fetchone()
            if row and row["signature"] == signature:
                return signature
            merged = self.atlas_store.read_merged(group, trim=True)
            if merged is None:
                with self._lock:
                    with self._conn:
                        self._conn.execute(
                            "DELETE FROM map_index_meta WHERE industry_group=?", (group,)
                        )
                        self._conn.execute(
                            "DELETE FROM map_companies WHERE industry_group=?", (group,)
                        )
                        self._conn.execute(
                            "DELETE FROM map_relations WHERE industry_group=?", (group,)
                        )
                self._points_cache = None
                return None
            self._write_group(group, signature, merged)
            return signature

    def _write_group(self, group: str, signature: str, merged: dict) -> None:
        data = merged.get("data") or {}
        meta = {key: value for key, value in data.items() if key not in _HEAVY_DATA_KEYS}
        companies = data.get("companies") if isinstance(data.get("companies"), list) else []
        relations = data.get("relations") if isinstance(data.get("relations"), list) else []
        company_rows = []
        for company in companies:
            if not isinstance(company, dict):
                continue
            company_id = str(company.get("id") or company.get("name") or "").strip()
            name = str(company.get("name") or "").strip()
            if not company_id or not name:
                continue
            location = company.get("location") if isinstance(company.get("location"), dict) else {}
            lng = _to_float(location.get("lng"))
            lat = _to_float(location.get("lat"))
            # 0,0 与越界坐标与前端 dataGuard 同口径：当作无坐标，不参与视野查询。
            if (
                lng is None
                or lat is None
                or (lng == 0 and lat == 0)
                or abs(lng) > 180
                or abs(lat) > 90
            ):
                lng = None
                lat = None
            company_rows.append(
                (
                    group,
                    company_id,
                    name,
                    normalize_name(name),
                    lng,
                    lat,
                    _dumps(slim_company(company)),
                    _dumps(company),
                )
            )
        relation_rows = _relation_rows(group, relations)
        built_at = _utc_now()
        with self._lock:
            with self._conn:
                self._conn.execute("DELETE FROM map_companies WHERE industry_group=?", (group,))
                self._conn.execute("DELETE FROM map_relations WHERE industry_group=?", (group,))
                self._conn.executemany(
                    "INSERT OR REPLACE INTO map_companies"
                    "(industry_group, company_id, name, norm_name, lng, lat, slim_json, full_json)"
                    " VALUES(?,?,?,?,?,?,?,?)",
                    company_rows,
                )
                self._conn.executemany(
                    "INSERT OR REPLACE INTO map_relations"
                    "(industry_group, relation_key, from_norm, to_norm, slim_json, full_json)"
                    " VALUES(?,?,?,?,?,?)",
                    relation_rows,
                )
                self._conn.execute(
                    "INSERT INTO map_index_meta"
                    "(industry_group, signature, built_at, company_count, relation_count, cleared, meta_json)"
                    " VALUES(?,?,?,?,?,?,?)"
                    " ON CONFLICT(industry_group) DO UPDATE SET"
                    " signature=excluded.signature, built_at=excluded.built_at,"
                    " company_count=excluded.company_count, relation_count=excluded.relation_count,"
                    " cleared=excluded.cleared, meta_json=excluded.meta_json",
                    (
                        group,
                        signature,
                        built_at,
                        len(company_rows),
                        len(relation_rows),
                        1 if merged.get("cleared") else 0,
                        _dumps(meta),
                    ),
                )
        self._points_cache = None

    # ---- 点位（首屏） ------------------------------------------------------

    def points(self, industry_group: str):
        """全量精简点位与精简关系：返回 (payload, signature)，从未上传返回 (None, None)。"""
        group = normalize_group(industry_group)
        signature = self.ensure_built(group)
        if signature is None:
            return None, None
        cached = self._points_cache
        if cached and cached[0] == group and cached[1] == signature:
            return cached[2], signature
        with self._lock:
            meta_row = self._conn.execute(
                "SELECT cleared, meta_json FROM map_index_meta WHERE industry_group=?", (group,)
            ).fetchone()
            company_rows = self._conn.execute(
                "SELECT slim_json FROM map_companies WHERE industry_group=? ORDER BY rowid",
                (group,),
            ).fetchall()
            relation_rows = self._conn.execute(
                "SELECT slim_json FROM map_relations WHERE industry_group=? ORDER BY rowid",
                (group,),
            ).fetchall()
        meta = json.loads(meta_row["meta_json"] or "{}") if meta_row else {}
        data = {
            **meta,
            "companies": [json.loads(row["slim_json"]) for row in company_rows],
            "relations": [json.loads(row["slim_json"]) for row in relation_rows],
        }
        payload = {
            "version": meta.get("schemaVersion") or _POINTS_VERSION,
            "industryId": group,
            "generatedAt": meta.get("generatedAt") or _utc_now(),
            "cleared": bool(meta_row["cleared"]) if meta_row else False,
            "data": data,
            "details": {},
        }
        self._points_cache = (group, signature, payload)
        return payload, signature

    # ---- 详情（放大 / 选中） -----------------------------------------------

    def _relation_full_rows(self, group: str, names: list, limit: int):
        """取与给定企业清单（标准化名称）任意一端相连的完整关系。"""
        seen_names = sorted({name for name in names if name})
        if not seen_names or limit <= 0:
            return [], False
        collected = []
        seen_keys = set()
        truncated = False
        with self._lock:
            for start in range(0, len(seen_names), _RELATION_QUERY_CHUNK):
                chunk = seen_names[start : start + _RELATION_QUERY_CHUNK]
                if len(collected) >= limit:
                    truncated = True
                    break
                placeholders = ",".join("?" for _ in chunk)
                rows = self._conn.execute(
                    f"SELECT relation_key, full_json FROM map_relations"
                    f" WHERE industry_group=? AND (from_norm IN ({placeholders})"
                    f" OR to_norm IN ({placeholders}))",
                    (group, *chunk, *chunk),
                ).fetchall()
                for row in rows:
                    key = row["relation_key"]
                    if key in seen_keys:
                        continue
                    if len(collected) >= limit:
                        truncated = True
                        break
                    seen_keys.add(key)
                    collected.append(row["full_json"])
        return [json.loads(raw) for raw in collected], truncated

    def details(
        self,
        industry_group: str,
        bbox,
        zoom=None,
        limit: int = _DEFAULT_DETAIL_LIMIT,
        relation_limit: int = _DEFAULT_RELATION_LIMIT,
    ):
        """按视野（bbox = [west, south, east, north]）查询完整企业详情与关系。"""
        group = normalize_group(industry_group)
        signature = self.ensure_built(group)
        if signature is None:
            return None
        west, south, east, north = bbox
        limit = max(1, min(int(limit or _DEFAULT_DETAIL_LIMIT), 5000))
        relation_limit = max(0, min(int(relation_limit or _DEFAULT_RELATION_LIMIT), 20000))
        with self._lock:
            rows = self._conn.execute(
                "SELECT norm_name, full_json FROM map_companies"
                " WHERE industry_group=? AND lng IS NOT NULL AND lat IS NOT NULL"
                " AND lng BETWEEN ? AND ? AND lat BETWEEN ? AND ? LIMIT ?",
                (group, west, east, south, north, limit + 1),
            ).fetchall()
        truncated = len(rows) > limit
        rows = rows[:limit]
        companies = [json.loads(row["full_json"]) for row in rows]
        relations, relations_truncated = self._relation_full_rows(
            group, [row["norm_name"] for row in rows], relation_limit
        )
        return {
            "industryId": group,
            "zoom": zoom,
            "bbox": [west, south, east, north],
            "companies": companies,
            "relations": relations,
            "truncated": truncated or relations_truncated,
            "companyCount": len(companies),
            "relationCount": len(relations),
        }

    def company_detail(self, industry_group: str, company_id: str = "", name: str = ""):
        """单家企业完整详情 + 与之相连的全部链内关系。"""
        group = normalize_group(industry_group)
        signature = self.ensure_built(group)
        if signature is None:
            return None
        row = None
        with self._lock:
            if company_id:
                row = self._conn.execute(
                    "SELECT norm_name, full_json FROM map_companies"
                    " WHERE industry_group=? AND company_id=?",
                    (group, company_id),
                ).fetchone()
            if row is None and name:
                row = self._conn.execute(
                    "SELECT norm_name, full_json FROM map_companies"
                    " WHERE industry_group=? AND norm_name=? LIMIT 1",
                    (group, normalize_name(name)),
                ).fetchone()
        if row is None:
            return {
                "industryId": group,
                "company": None,
                "relations": [],
            }
        relations, relations_truncated = self._relation_full_rows(
            group, [row["norm_name"]], _COMPANY_RELATION_LIMIT
        )
        return {
            "industryId": group,
            "company": json.loads(row["full_json"]),
            "relations": relations,
            "relationsTruncated": relations_truncated,
        }


# ---- 服务层单例与预热 ------------------------------------------------------

_MAP_STORES: "dict[str, tuple[object, MapStore]]" = {}
_MAP_STORES_LOCK = threading.Lock()


def get_map_store(atlas_store, db_path: str) -> MapStore:
    """按 atlas 库路径复用同一个 MapStore（service.py 与 standalone_server.py 共用）。"""
    key = str(Path(db_path).resolve())
    with _MAP_STORES_LOCK:
        entry = _MAP_STORES.get(key)
        if entry and entry[0] is atlas_store:
            return entry[1]
        store = MapStore(atlas_store, db_path)
        _MAP_STORES[key] = (atlas_store, store)
        return store


def warm_map_index(map_store: MapStore) -> None:
    """启动后台预热：把三个产业组的点位索引先建好，首个用户不用等构建。"""
    for group in ("storage", "compute", "integrated-circuit"):
        try:
            if map_store.atlas_store.group_meta(group) is None:
                continue
            map_store.ensure_built(group)
        except Exception:  # noqa: BLE001 —— 预热是尽力而为
            continue
