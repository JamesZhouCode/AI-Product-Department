"""同一企业共用一套财报。比较、确认和历史回退都在调用方的写事务中执行。"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import zlib
from typing import Any


class ReviewRequired(ValueError):
    def __init__(self, review: dict):
        self.review = review
        super().__init__("财报或企业名册有变动，未写入。请核对受影响企业、产业链及字段后确认。")


class ReviewConflict(ValueError):
    """已经过期的确认、回退请求不能再次写入。"""


SHEETS = {"bs": "资产负债表", "is": "利润表", "cf": "现金流量表", "rev": "营业收入构成"}
# 只备份这五个基础数据表。归属、企业名册、其他企业和派生指标不随报表回退。
TABLES = {
    "bs": ("fr_balance_sheet", "period_code, scope"),
    "is": ("fr_income_statement", "period_code, scope"),
    "cf": ("fr_cash_flow", "period_code, scope"),
    "rev": ("fr_revenue_composition", "dim_type, period_code, product_name, product_seq"),
    "notes": ("fr_statement_note", "sheet_type"),
}
PRODUCT_FIELDS = {
    "revenue": "营业收入", "cost": "成本", "gross_profit": "毛利", "revenue_share": "收入占比",
    "gross_margin": "毛利率", "gross_profit_share": "毛利贡献占比",
}
RATIOS = {"debt_ratio", "revenue_share", "gross_margin", "gross_profit_share"}


def composition_rows(rows):
    """模板按跨期原行编号。未提供序号的旧调用方按同一期同名行的出现顺序编号。"""
    seen = {}
    for row in rows:
        name = str(row.get("product_name") or "").strip()
        if not name:
            continue
        group = (row["period_code"], name)
        used = seen.setdefault(group, set())
        seq = row["product_seq"] if "product_seq" in row else max(used, default=0) + 1
        # 0 表示旧库只剩下的一行，不能和同期间同名的新行并存。
        if type(seq) is not int or seq < 0 or seq in used or 0 in used or (seq == 0 and used):
            raise ValueError(f"{group[0]} {name} 的同名行序号无效或重复：{seq}")
        used.add(seq)
        yield {**row, "product_name": name, "product_seq": seq}


def _encode(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _columns(conn):
    # 列名只来自受控表结构，恢复时也按当前列白名单写入。产品明细自增行号不对外引用。
    return {sheet: [r[1] for r in conn.execute(f"PRAGMA table_info({table})") if r[1] != "id"]
            for sheet, (table, _) in TABLES.items()}


def _snapshot(conn, columns, cid):
    return {sheet: [dict(r) for r in conn.execute(
        f"SELECT {','.join(columns[sheet])} FROM {table} WHERE company_id=? ORDER BY {order}", (cid,)
    )] for sheet, (table, order) in TABLES.items()}


def _identity(conn, cid):
    row = conn.execute("SELECT full_name,stock_code,credit_code FROM fr_company WHERE company_id=?", (cid,)).fetchone()
    if row is None:
        raise ReviewConflict("企业已移除，无法恢复此批次。")
    chains = [r[0] for r in conn.execute(
        "SELECT chain_code FROM fr_company_chain WHERE company_id=? ORDER BY chain_code", (cid,)
    )]
    return {"id": cid, "name": row[0], "code": row[1] or "", "credit": row[2], "chains": chains}


def _digest(conn, columns, ids):
    fingerprint = hashlib.sha256()
    for cid in sorted(ids):
        snapshot = _snapshot(conn, columns, cid)
        # 旧版快照没有序号。仅迁移标记不改变版本摘要，实际分行仍参与过期检查。
        for row in snapshot["rev"]:
            if row["product_seq"] == 0:
                del row["product_seq"]
        fingerprint.update(_encode([_identity(conn, cid), snapshot]))
    return fingerprint.hexdigest()


class ReportReview:
    """一个导入批次的字段变动。提交时重新计算摘要，拒绝以过期预览覆盖新数据。"""

    def __init__(self, conn, source, specs, labels, number):
        self.conn = conn
        self.columns = _columns(conn)
        self.specs = specs
        self.labels = labels
        self.number = number
        self.fingerprint = hashlib.sha256(_encode(source))
        self.groups = []
        self.previous = {}
        self.counts = {"changed": 0, "added": 0, "protected": 0, "removed": 0, "precision": 0}
        self.seen = set()

    def prepare(self, cid, parsed, region_rows=None):
        if cid in self.seen:
            raise ValueError("同一企业在导入包中对应多份财报，请先核实。")
        self.seen.add(cid)
        before = _snapshot(self.conn, self.columns, cid)
        if not any(before.values()):
            return parsed, region_rows
        identity = _identity(self.conn, cid)
        self.fingerprint.update(_encode([identity, before]))
        changes = []
        plan = dict(parsed)

        def diff(sheet, period, scope, label, old, new, unit="亿元", *, removal=False):
            if old == new:
                return old
            action = "removed" if removal else "protected" if new is None else "added" if old is None else "changed"
            # 金额使用亿元，十分钱以内的同号非零尾差保留旧值。绝不把零、空或符号变化吞掉。
            if unit and old and new and (old > 0) == (new > 0) and abs(old - new) < (1e-10 if unit == "比率" else 1e-9):
                action = "precision"
            self.counts[action] += 1
            changes.append({"sheet": SHEETS.get(sheet, sheet), "period": period, "scope": scope,
                            "field": label, "old": old, "new": new, "unit": unit, "action": action})
            return old if action in ("protected", "precision") else new

        for sheet, fields in self.specs.items():
            existing = {(r["period_code"], r["scope"]): r for r in before[sheet]}
            plan[sheet] = {}
            for key, incoming in (parsed.get(sheet) or {}).items():
                period, scope = key
                old = existing.get(key, {})
                merged = {}
                for col in fields:
                    prev = old.get(col)
                    value = self.number(incoming.get(col))
                    # 未提供的扩展列与空单元格均不得清掉旧值，零是有效值。
                    if col in incoming or value is not None:
                        merged[col] = diff(sheet, period, "合并" if scope == "consolidated" else "本部",
                                           self.labels.get(col, col), prev, value, "比率" if col in RATIOS else "亿元")
                    else:
                        merged[col] = prev
                if any(old.get(k) != v for k, v in merged.items()):
                    plan[sheet][key] = merged

        plan["rev_prod_rows"] = self._composition(before["rev"], "product", parsed.get("rev_prod_rows"), diff)
        region_rows = self._composition(before["rev"], "region", region_rows, diff)
        notes = {r["sheet_type"]: r["note_text"] for r in before["notes"]}
        plan["notes"] = {}
        for sheet, note in (parsed.get("notes") or {}).items():
            if note and note != notes.get(sheet):
                diff(sheet, "", "", "编制说明", notes.get(sheet), note, "")
                plan["notes"][sheet] = note

        if changes:
            self.groups.append({**identity, "changes": changes})
            if any(c["action"] not in ("protected", "precision") for c in changes):
                self.previous[cid] = before
        return plan, region_rows

    def _composition(self, existing, dim, rows, diff):
        if rows is None:
            return None
        incoming = {}
        last_seq = {}
        for r in composition_rows(rows):
            name, seq = r["product_name"], r["product_seq"]
            incoming[r["period_code"], name, seq] = r
            last_seq[name] = max(last_seq.get(name, 0), seq)
        old = {}
        for r in existing:
            if r["dim_type"] != dim:
                continue
            period, name, seq = r["period_code"], r["product_name"], r["product_seq"]
            # v4 解析器只留下最后一个同名分项。重导时不能把它的成本等空值保护到第一行。
            if seq == 0 and (period, name, 0) not in incoming:
                seq = last_seq.get(name, 1)
            old[period, name, seq] = r
        periods = {p for (p, _, _), r in incoming.items() if any(self.number(r.get(k)) is not None for k in PRODUCT_FIELDS)}
        repeated = {name for _, name, seq in old.keys() | incoming.keys() if seq > 1}
        merged = []
        changed = False
        for key in sorted(old.keys() | incoming.keys()):
            period, name, seq = key
            display = f"{name}（{seq or 1}）" if name in repeated else name
            prev = old.get(key, {})
            new = incoming.get(key)
            if period not in periods and prev:
                # 整期缺失或空模板不替换已有构成。新旧分类不能直接相加。
                merged.append(prev)
                if new is None:
                    continue
            remove = new is None and period in periods
            row = dict(new or prev)
            for col, label in PRODUCT_FIELDS.items():
                value = self.number((new or {}).get(col))
                previous = prev.get(col)
                row[col] = diff("rev", period, "产品" if dim == "product" else "地区", f"{display} · {label}",
                                previous, value, "比率" if col in RATIOS else "亿元", removal=remove)
                if row[col] != previous:
                    changed = True
            if not remove and (period in periods or not prev):
                if prev and any(row[k] is not None for k in PRODUCT_FIELDS):
                    row["is_unfilled"] = False
                merged.append(row)
        return merged if changed else None

    def _company_removals(self, removed_ids):
        # 此处事务中已重建目标链归属，剩余链决定是仅解绑还是级联删除整户。
        removals = []
        for cid in sorted(removed_ids):
            identity = _identity(self.conn, cid)
            remaining = identity["chains"]
            removals.append({
                "id": cid, "name": identity["name"], "code": identity["code"],
                "remainingChains": remaining, "willDelete": not remaining,
            })
            # 被移除的企业不经过 prepare，仍需防止复核后删除新报表或失去最后一条归属。
            self.fingerprint.update(_encode([identity, _snapshot(self.conn, self.columns, cid)]))
        return removals

    def validate(
        self, token, allow_removals, *, chain_code=None, removed_ids=(), allow_company_removals=False
    ):
        removals = self._company_removals(removed_ids)
        self.fingerprint.update(_encode([self.groups, removals]))
        current = self.fingerprint.hexdigest()
        needs_review = bool(removals or self.previous or self.counts["protected"])
        if token and (token != current or not needs_review):
            raise ReviewConflict("财报、归属或文件已变化，原确认失效。请重新上传并复核。")
        if not needs_review:
            return
        if (
            not token
            or (self.counts["removed"] and not allow_removals)
            or (removals and allow_company_removals is not True)
        ):
            chains = {cc for g in self.groups for cc in g["chains"]}
            if removals:
                chains.add(chain_code)
            raise ReviewRequired({
                "token": current, "companies": self.groups, "counts": self.counts,
                "chains": sorted(chains), "chainCode": chain_code,
                "unlinked": [company["name"] for company in removals],
                "companyRemovals": removals,
            })

    def record(self, batch_id):
        if not self.previous:
            return 0
        subjects = [{k: g[k] for k in ("id", "name", "code", "chains")}
                    for g in self.groups if g["id"] in self.previous]
        self.conn.execute(
            "INSERT INTO fr_report_version(batch_id,subjects_json,previous_data,applied_hash) VALUES(?,?,?,?)",
            (batch_id, _encode(subjects).decode(), zlib.compress(_encode(self.previous)),
             _digest(self.conn, self.columns, self.previous)),
        )
        self.conn.execute(
            "DELETE FROM fr_report_version WHERE batch_id IN "
            "(SELECT batch_id FROM fr_report_version ORDER BY batch_id DESC LIMIT -1 OFFSET 100)"
        )
        return len(subjects)


def list_versions(conn, chain_code):
    result = []
    for row in conn.execute("""
        SELECT v.batch_id,v.subjects_json,v.restored_at,b.file_name,b.imported_at
        FROM fr_report_version v JOIN fr_import_batch b USING(batch_id) ORDER BY v.batch_id DESC
    """):
        subjects = json.loads(row["subjects_json"])
        if any(chain_code in item["chains"] for item in subjects):
            result.append({"batchId": row["batch_id"], "fileName": row["file_name"],
                           "importedAt": row["imported_at"], "restoredAt": row["restored_at"],
                           "subjects": subjects})
    return result


def restore_version(conn: sqlite3.Connection, batch_id: int, now: str):
    row = conn.execute(
        "SELECT previous_data,applied_hash,restored_at FROM fr_report_version WHERE batch_id=?", (batch_id,)
    ).fetchone()
    if not row or row["restored_at"]:
        raise ReviewConflict("该批次没有可恢复的版本，或已恢复。")
    previous = json.loads(zlib.decompress(row["previous_data"]))
    columns = _columns(conn)
    ids = sorted(int(k) for k in previous)
    if _digest(conn, columns, ids) != row["applied_hash"]:
        raise ReviewConflict("批次中的企业已有后续更新或归属变化，为防止覆盖，未执行回退。")
    batches = {r[0] for r in conn.execute("SELECT batch_id FROM fr_import_batch")}
    for cid in ids:
        for sheet, (table, _) in TABLES.items():
            conn.execute(f"DELETE FROM {table} WHERE company_id=?", (cid,))
            cols = columns[sheet]
            rows = previous[str(cid)][sheet]
            for item in rows:
                if sheet == "rev":
                    item.setdefault("product_seq", 0)
                if "batch_id" in item and item["batch_id"] not in batches:
                    item["batch_id"] = None
            conn.executemany(
                f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})",
                [[item[c] for c in cols] for item in rows],
            )
    conn.execute("UPDATE fr_report_version SET restored_at=? WHERE batch_id=?", (now, batch_id))
    return ids
