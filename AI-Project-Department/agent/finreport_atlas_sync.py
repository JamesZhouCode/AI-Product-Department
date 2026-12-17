"""财报模块与产业链主页同源同步层（纯标准库）。

数据源优先级与产业链主页前端 useAppData.js 严格一致：
1. 若管理员已在主页上传 Excel 并落入 agent/data/atlas.db，优先取 atlas.db 合并数据；
2. 否则直接读取主页内置分片 frontend/public/data/industries/{ic,storage,compute}-chain.json。

职责：
- 将主页各链的上/中/下游 + 一级环节 + 二级环节骨架及在链户数/上市户数同步至 finreport.db；
- 为单户/批量入库的财报企业按主页权威清单精确解析主归属链、一级/二级环节及全部跨链归属。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from finreport_store import FinReportStore, PLANNED_CHAINS, normalize_chain_code, security_code

AGENT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = AGENT_DIR.parent
HOMEPAGE_INDUSTRIES_DIR = PROJECT_DIR / "frontend" / "public" / "data" / "industries"
DEFAULT_ATLAS_DB = AGENT_DIR / "data" / "atlas.db"

CHAIN_SOURCE_SPECS: list[dict[str, Any]] = [
    {
        "chain_code": "ic",
        "atlas_group_id": "integrated-circuit",
        "chain_file": "ic-chain.json",
        "name": "集成电路产业链",
        "short_name": "集成电路",
        "en_label": "SEMICONDUCTOR CHAIN",
        "tagline": "高研发密度与国产替代毛利韧性 · 与产业链主页一级 / 二级环节骨架同源",
        "color_token": "--chart-1",
        "sort_order": 1,
    },
    {
        "chain_code": "storage",
        "atlas_group_id": "storage",
        "chain_file": "storage-chain.json",
        "name": "储能产业链",
        "short_name": "储能",
        "en_label": "ENERGY STORAGE CHAIN",
        "tagline": "出海毛利溢价与高创现现金牛 · 与产业链主页一级 / 二级环节骨架同源",
        "color_token": "--chart-2",
        "sort_order": 2,
    },
    {
        "chain_code": "compute",
        "atlas_group_id": "compute",
        "chain_file": "compute-chain.json",
        "name": "算力产业链",
        "short_name": "算力",
        "en_label": "AI COMPUTING CHAIN",
        "tagline": "AI 基建高速扩张 · 与产业链主页一级 / 二级环节骨架同源",
        "color_token": "--chart-3",
        "sort_order": 3,
    },
]

CHAIN_PRIORITY_ORDER = ("ic", "storage", "compute")


def normalize_company_name(name: Any) -> str:
    """统一企业全称格式，消除全半角括号与多余空白差异。"""
    s = str(name or "").strip()
    if not s:
        return ""
    s = s.replace("(", "（").replace(")", "）")
    s = re.sub(r"\s+", "", s)
    return s


def _clean_str(val: Any, default: str = "") -> str:
    if val is None:
        return default
    s = str(val).strip()
    return s if s and s.lower() not in {"none", "nan", "null"} else default


def _first_str(val: Any) -> str:
    if isinstance(val, list):
        for item in val:
            s = _clean_str(item)
            if s:
                return s
        return ""
    return _clean_str(val)


def _extract_region(comp: dict[str, Any]) -> str:
    reg = comp.get("region")
    prov = _clean_str(comp.get("province"))
    if isinstance(reg, dict):
        prov = _clean_str(reg.get("province")) or prov
        city = _clean_str(reg.get("city"))
        raw = prov or city
    else:
        raw = _clean_str(reg) or prov
    raw = re.sub(r"(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$", "", raw)
    return raw


def _normalize_tier(comp: dict[str, Any]) -> str:
    tier_raw = _clean_str(comp.get("tier")).lower()
    label = _clean_str(comp.get("tierLabel"))
    if tier_raw == "leader" or "龙头" in label:
        return "龙头企业"
    if tier_raw == "core" or "核心" in label or "骨干" in label:
        return "重点骨干"
    if label and label not in {"未评级", "一般", "长尾", "尾部"}:
        return label
    return "上市企业" if _is_listed_company(comp) else "在链企业"


def _is_listed_company(comp: dict[str, Any]) -> bool:
    ls = _clean_str(comp.get("listStatus"))
    if ls == "上市":
        return True
    if _clean_str(comp.get("stockCode")) or _clean_str(comp.get("code")):
        return True
    if _clean_str(comp.get("companyType")).lower() == "listed":
        return True
    board = _clean_str(comp.get("board"))
    if board and board not in {"未上市", "非上市", "无"}:
        return True
    return False


def catalog_stock_codes(comp: dict[str, Any]) -> list[str]:
    raw = _clean_str(comp.get("stockCode")) or _clean_str(comp.get("code"))
    codes = [security_code(v) for v in re.split(r"[;；,，/\s]+", raw)]
    # A+H 名单保留两个证券代码，主代码延续已有的六位优先口径。
    return sorted(dict.fromkeys(c for c in codes if c), key=len, reverse=True)


def _extract_stock_code(comp: dict[str, Any]) -> str:
    return next(iter(catalog_stock_codes(comp)), "")


def _build_chain_entry_from_chain_json(spec: dict[str, Any], path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    stats = data.get("stats") or {}
    raw_levels = data.get("levels") or []
    raw_companies = data.get("companies") or []

    levels: list[dict[str, Any]] = []
    for idx, lv in enumerate(raw_levels, start=1):
        children_out: list[dict[str, Any]] = []
        child_listed_sum = 0
        for sub_idx, ch in enumerate(lv.get("children") or [], start=1):
            sub_listed = int(ch.get("listedCount") or 0)
            child_listed_sum += sub_listed
            children_out.append(
                {
                    "name": _clean_str(ch.get("label")),
                    "node_key": _clean_str(ch.get("nodeKey")),
                    "code2": _clean_str(ch.get("code2")),
                    "note": _clean_str(ch.get("note")),
                    "pool_count": int(ch.get("companyCount") or 0),
                    "listed_count": sub_listed,
                    "sort_order": int(ch.get("order") or sub_idx),
                }
            )
        lv_listed = (
            int(lv["listedCount"])
            if lv.get("listedCount") is not None
            else child_listed_sum
        )
        levels.append(
            {
                "name": _clean_str(lv.get("label")),
                "code": _clean_str(lv.get("code")),
                "position": _clean_str(lv.get("position")),
                "note": _clean_str(lv.get("note")),
                "pool_count": int(lv.get("companyCount") or 0),
                "listed_count": lv_listed,
                "sort_order": int(lv.get("order") or idx),
                "children": children_out,
            }
        )

    return _index_chain_companies(
        spec=spec,
        source_name=path.name,
        pool_total=int(stats.get("companies") or len(raw_companies)),
        listed_target=int(stats.get("listed") or sum(1 for c in raw_companies if _is_listed_company(c))),
        levels=levels,
        raw_companies=raw_companies,
    )


def _try_load_from_atlas_db(
    spec: dict[str, Any],
    atlas_db_path: Path | None,
    *,
    atlas_store: Any = None,
) -> dict[str, Any] | None:
    """若管理员已在主页上传了该产业组 Excel 至 atlas.db，则优先以 atlas.db 为准。

    在服务进程内优先直接复用已有的 atlas_store 实例，避免新建连接触发 DDL 写锁冲突。
    """
    if atlas_store is not None:
        merged = atlas_store.read_merged(spec["atlas_group_id"], trim=True)
    else:
        if not atlas_db_path or not atlas_db_path.exists():
            return None
        try:
            from atlas_store import AtlasStore
        except ImportError:
            return None

        atlas = AtlasStore(atlas_db_path)
        try:
            merged = atlas.read_merged(spec["atlas_group_id"], trim=True)
        finally:
            atlas.close()
    if not merged or not isinstance(merged.get("data"), dict):
        return None
    raw_companies = merged["data"].get("companies") or []
    if not raw_companies:
        return None

    # 从管理员上传的企业数据动态汇总一级 / 二级环节计数
    l1_order: list[str] = []
    l1_pool: dict[str, int] = {}
    l1_listed: dict[str, int] = {}
    l2_order: dict[str, list[str]] = {}
    l2_pool: dict[tuple[str, str], int] = {}
    l2_listed: dict[tuple[str, str], int] = {}

    for comp in raw_companies:
        l1 = _first_str(comp.get("level1")) or _clean_str(comp.get("chain")) or _clean_str(comp.get("primarySegment"))
        l2 = _first_str(comp.get("level2")) or _clean_str(comp.get("secondarySegment"))
        if not l1:
            continue
        is_ls = _is_listed_company(comp)
        if l1 not in l1_pool:
            l1_order.append(l1)
            l1_pool[l1] = 0
            l1_listed[l1] = 0
            l2_order[l1] = []
        l1_pool[l1] += 1
        if is_ls:
            l1_listed[l1] += 1
        if l2:
            key = (l1, l2)
            if key not in l2_pool:
                l2_order[l1].append(l2)
                l2_pool[key] = 0
                l2_listed[key] = 0
            l2_pool[key] += 1
            if is_ls:
                l2_listed[key] += 1

    levels = [
        {
            "name": l1,
            "code": f"{idx:02d}",
            "position": "",
            "note": "",
            "pool_count": l1_pool[l1],
            "listed_count": l1_listed[l1],
            "sort_order": idx,
            "children": [
                {
                    "name": l2,
                    "node_key": f"{idx:02d}-{l1}-{l2}",
                    "code2": f"{idx:02d}{sub_idx:02d}",
                    "note": "",
                    "pool_count": l2_pool[(l1, l2)],
                    "listed_count": l2_listed[(l1, l2)],
                    "sort_order": sub_idx,
                }
                for sub_idx, l2 in enumerate(l2_order.get(l1, []), start=1)
            ],
        }
        for idx, l1 in enumerate(l1_order, start=1)
    ]

    return _index_chain_companies(
        spec=spec,
        source_name=f"atlas.db:{spec['atlas_group_id']}",
        pool_total=len(raw_companies),
        listed_target=sum(1 for c in raw_companies if _is_listed_company(c)),
        levels=levels,
        raw_companies=raw_companies,
    )


def _index_chain_companies(
    *,
    spec: dict[str, Any],
    source_name: str,
    pool_total: int,
    listed_target: int,
    levels: list[dict[str, Any]],
    raw_companies: list[dict[str, Any]],
) -> dict[str, Any]:
    by_stock: dict[str, dict[str, Any]] = {}
    by_credit: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    alias_hits: dict[str, list[dict[str, Any]]] = {}

    for comp in raw_companies:
        full_name = _clean_str(comp.get("fullName") or comp.get("name"))
        if not full_name:
            continue
        codes = catalog_stock_codes(comp)
        sc = codes[0] if codes else ""
        cc = _clean_str(comp.get("creditCode"))
        l1 = _first_str(comp.get("level1")) or _clean_str(comp.get("chain"))
        l2 = _first_str(comp.get("level2")) or _clean_str(comp.get("sector"))
        aliases = [
            _clean_str(a)
            for a in (comp.get("aliases") if isinstance(comp.get("aliases"), list) else [])
            if _clean_str(a)
        ]
        board = _clean_str(comp.get("board"))
        if board in {"未上市", "非上市", "无"}:
            board = ""
        rec = {
            "chain_code": spec["chain_code"],
            "chain_short": spec["short_name"],
            "source_list": source_name,
            "full_name": full_name,
            "stock_code": sc,
            "credit_code": cc,
            "aliases": aliases,
            "level1": l1,
            "level2": l2,
            "tier": _normalize_tier(comp),
            "tier_raw": _clean_str(comp.get("tier")).lower(),
            "is_listed": _is_listed_company(comp),
            "region": _extract_region(comp),
            "board": board,
        }
        for stock in codes:
            by_stock.setdefault(stock, rec)
        if cc and cc not in by_credit:
            by_credit[cc] = rec
        norm_full = normalize_company_name(full_name)
        if norm_full and norm_full not in by_name:
            by_name[norm_full] = rec
        for al in aliases:
            norm_al = normalize_company_name(al)
            if norm_al:
                alias_hits.setdefault(norm_al, []).append(rec)

    # 仅保留无歧义的唯一简称索引
    by_alias = {k: v[0] for k, v in alias_hits.items() if len(v) == 1}

    return {
        "spec": spec,
        "source_name": source_name,
        "pool_total": pool_total,
        "listed_target": listed_target,
        "levels": levels,
        "by_stock": by_stock,
        "by_credit": by_credit,
        "by_name": by_name,
        "by_alias": by_alias,
    }


def load_homepage_chain_catalogs(
    *,
    industries_dir: Path = HOMEPAGE_INDUSTRIES_DIR,
    atlas_db_path: Path | None = DEFAULT_ATLAS_DB,
) -> dict[str, dict[str, Any]]:
    """加载与产业链主页 100% 同源的三大产业链骨架与在链企业索引。"""
    catalogs: dict[str, dict[str, Any]] = {}
    for spec in CHAIN_SOURCE_SPECS:
        entry = _try_load_from_atlas_db(spec, atlas_db_path) if atlas_db_path else None
        if entry is None:
            json_path = Path(industries_dir) / spec["chain_file"]
            if json_path.exists():
                entry = _build_chain_entry_from_chain_json(spec, json_path)
        if entry is not None:
            catalogs[spec["chain_code"]] = entry
    return catalogs


def sync_homepage_skeleton_to_store(
    store: FinReportStore,
    *,
    industries_dir: Path = HOMEPAGE_INDUSTRIES_DIR,
    atlas_db_path: Path | None = DEFAULT_ATLAS_DB,
) -> dict[str, dict[str, Any]]:
    """将产业链主页的一级 / 二级环节骨架同步写入 finreport.db。"""
    catalogs = load_homepage_chain_catalogs(industries_dir=industries_dir, atlas_db_path=atlas_db_path)
    for spec in CHAIN_SOURCE_SPECS:
        code = spec["chain_code"]
        entry = catalogs.get(code)
        store.upsert_chain(
            code,
            atlas_group_id=spec["atlas_group_id"],
            name=spec["name"],
            short_name=spec["short_name"],
            en_label=spec["en_label"],
            tagline=spec["tagline"],
            color_token=spec["color_token"],
            status="active",
            pool_total=entry["pool_total"] if entry else 0,
            listed_target=entry["listed_target"] if entry else 0,
            sort_order=spec["sort_order"],
        )
        if entry and entry["levels"]:
            store.replace_chain_skeleton(code, entry["levels"])

    for idx, pname in enumerate(PLANNED_CHAINS, start=10):
        short = pname.replace("产业链", "")
        store.upsert_chain(
            f"planned_{idx}",
            name=pname,
            short_name=short,
            status="planned",
            sort_order=idx,
        )
    return catalogs


def resolve_company_homepage_memberships(
    catalogs: dict[str, dict[str, Any]],
    *,
    stock_code: str = "",
    credit_code: str = "",
    full_name: str = "",
    short_name: str = "",
    preferred_chain: str = "",
) -> dict[str, Any]:
    """按产业链主页权威清单，解析企业在三大链中的主归属与跨链一级/二级环节。

    返回：
    {
      "matched": bool,
      "memberships": [...],  # 直接传给 FinReportStore.save_parsed_workbook
      "meta": {"credit_code", "full_name", "region", "board", "aliases", "tier"}
    }
    """
    sc = security_code(stock_code)
    cc = _clean_str(credit_code)
    norm_full = normalize_company_name(full_name)
    norm_short = normalize_company_name(short_name)

    matches: dict[str, dict[str, Any]] = {}
    for code in CHAIN_PRIORITY_ORDER:
        entry = catalogs.get(code)
        if not entry:
            continue
        hit = None
        if sc and sc in entry["by_stock"]:
            hit = entry["by_stock"][sc]
        if hit and (
            (cc and hit.get("credit_code") and hit["credit_code"] != cc)
            or (norm_full and normalize_company_name(hit["full_name"]) != norm_full)
        ):
            hit = None
        if hit is None and cc and cc in entry["by_credit"]:
            hit = entry["by_credit"][cc]
        if hit is None and norm_full and norm_full in entry["by_name"]:
            hit = entry["by_name"][norm_full]
        if hit is None and norm_short and norm_short in entry["by_alias"]:
            hit = entry["by_alias"][norm_short]
        if hit is not None:
            matches[code] = hit

    if not matches:
        return {"matched": False, "memberships": [], "meta": {}}

    pref_code = normalize_chain_code(preferred_chain) if preferred_chain else ""
    if pref_code and pref_code in matches:
        primary_code = pref_code
    else:
        # 多链命中时优先选择「主页标为上市 / 龙头」的链，并列按 ic -> storage -> compute 稳定裁定
        def rank_key(c_code: str) -> tuple[int, int, int]:
            rec = matches[c_code]
            listed_score = 0 if rec["is_listed"] else 1
            leader_score = 0 if rec["tier_raw"] == "leader" else (1 if rec["tier_raw"] == "core" else 2)
            order_score = CHAIN_PRIORITY_ORDER.index(c_code) if c_code in CHAIN_PRIORITY_ORDER else 99
            return (listed_score, leader_score, order_score)

        primary_code = min(matches.keys(), key=rank_key)

    prim = matches[primary_code]
    memberships: list[dict[str, Any]] = [
        {
            "chain_code": primary_code,
            "is_primary": True,
            "level1_segment": prim["level1"],
            "level2_segment": prim["level2"],
            "level3_segment": "",
            "tier": prim["tier"],
            "cross_label": "",
            "source_list": prim["source_list"],
        }
    ]

    for c_code in CHAIN_PRIORITY_ORDER:
        if c_code == primary_code or c_code not in matches:
            continue
        rec = matches[c_code]
        seg_txt = f"{rec['level1']} / {rec['level2']}" if (rec["level1"] and rec["level2"]) else rec["level1"]
        cross_label = f"{rec['chain_short']} · {seg_txt}" if seg_txt else rec["chain_short"]
        memberships.append(
            {
                "chain_code": c_code,
                "is_primary": False,
                "level1_segment": rec["level1"],
                "level2_segment": rec["level2"],
                "level3_segment": "",
                "tier": rec["tier"],
                "cross_label": cross_label,
                "source_list": rec["source_list"],
            }
        )

    # 汇总补齐多链上的公共主数据（信用代码 / 地区 / 板块 / 别名）
    resolved_cc = cc or next((m["credit_code"] for m in matches.values() if m["credit_code"]), "")
    resolved_region = prim["region"] or next((m["region"] for m in matches.values() if m["region"]), "")
    resolved_board = prim["board"] or next((m["board"] for m in matches.values() if m["board"]), "")
    merged_aliases: list[str] = []
    for m in matches.values():
        for al in m["aliases"]:
            if al not in merged_aliases:
                merged_aliases.append(al)

    return {
        "matched": True,
        "primaryChain": primary_code,
        "memberships": memberships,
        "meta": {
            "credit_code": resolved_cc,
            "full_name": prim["full_name"],
            "region": resolved_region,
            "board": resolved_board,
            "aliases": merged_aliases,
            "tier": prim["tier"],
        },
    }
