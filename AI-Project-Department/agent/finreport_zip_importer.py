"""产业链财报整包 ZIP 异步批量替换引擎（纯标准库 + openpyxl）。

设计原则：
1. 严格绑定当前选中的产业链（chain_code），绝不触碰其他产业链的归属与数据；
2. 不落盘 Excel 原件 BLOB（store_blob=False），保持 finreport.db 轻量；
3. 两阶段提交：先全量解析压缩包内所有标准五页基础分析表并实时汇报进度，
   确认至少有 1 份有效财报后，再以单事务原子替换目标产业链数据；
   若压缩包无效或无有效财报，直接报错且保持原数据丝毫不变。
"""

from __future__ import annotations

import hashlib
import os
import re
import tempfile
import threading
import uuid
import zipfile
from pathlib import Path
from typing import Any

from finreport_atlas_sync import (
    CHAIN_SOURCE_SPECS,
    HOMEPAGE_INDUSTRIES_DIR,
    _build_chain_entry_from_chain_json,
    _try_load_from_atlas_db,
    normalize_company_name,
)
from finreport_parser import NotFinReportWorkbookError, parse_basic_workbook
from finreport_store import FinReportStore, normalize_chain_code, utc_now

CHAIN_SPECS_BY_CODE: dict[str, dict[str, Any]] = {
    spec["chain_code"]: spec for spec in CHAIN_SOURCE_SPECS
}
MAX_REPORTED_ITEMS = 60
MAX_RETAINED_JOBS = 30
# ZIP 安全防护阈值（防压缩炸弹与异常大包拖垮内存）
MAX_ZIP_UPLOAD_BYTES = 256 * 1024 * 1024
MAX_ZIP_XLSX_FILES = 2000
MAX_SINGLE_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
MAX_TOTAL_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024


def get_upload_tmp_dir(finreport_store: FinReportStore | None) -> Path:
    """专用财报上传临时目录（位于 finreport.db 同目录，便于启动清理与磁盘可控）。"""
    if finreport_store is not None:
        base = finreport_store.db_path.parent / ".tmp_finreport_uploads"
    else:
        base = Path(tempfile.gettempdir()) / "finreport_uploads"
    base.mkdir(parents=True, exist_ok=True)
    return base


def cleanup_stale_temp_zips(finreport_store: FinReportStore | None = None) -> int:
    """服务启动时清理上次异常退出（如 kill -9 / OOM）残留的财报临时 ZIP 文件。"""
    tmp_dir = get_upload_tmp_dir(finreport_store)
    removed = 0
    for item in tmp_dir.glob("finreport_*.zip"):
        try:
            item.unlink(missing_ok=True)
            removed += 1
        except OSError:
            continue
    return removed


def _decode_zip_member_name(info: zipfile.ZipInfo) -> str:
    """兼容 macOS / Windows 打包的中文文件名（UTF-8 / GBK）。"""
    raw_name = info.filename
    if info.flag_bits & 0x800:
        return raw_name
    try:
        raw_bytes = raw_name.encode("cp437")
    except UnicodeEncodeError:
        return raw_name
    for enc in ("utf-8", "gbk", "gb18030"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_name


def _is_candidate_xlsx(display_name: str) -> bool:
    """判断 ZIP 条目是否为候选 Excel 文件（自动过滤路径穿越、系统垃圾与临时锁文件）。"""
    if not display_name or display_name.endswith("/"):
        return False
    parts = [p for p in display_name.replace("\\", "/").split("/") if p]
    if not parts:
        return False
    if any(p in ("..", "__MACOSX") or p.startswith(".") for p in parts):
        return False
    base = parts[-1]
    if base.startswith("~$") or base.startswith("."):
        return False
    return base.lower().endswith(".xlsx")


def _load_target_chain_catalog(
    chain_code: str,
    atlas_db_path: Path | None,
    *,
    atlas_store: Any = None,
) -> dict[str, Any] | None:
    """仅加载目标产业链的权威目录（优先复用进程内 atlas_store，其次 atlas.db，最后内置分片），整批任务只读一次。"""
    spec = CHAIN_SPECS_BY_CODE.get(chain_code)
    if not spec:
        return None
    if atlas_store is not None or atlas_db_path:
        try:
            entry = _try_load_from_atlas_db(
                spec,
                Path(atlas_db_path) if atlas_db_path else None,
                atlas_store=atlas_store,
            )
            if entry:
                return entry
        except Exception:  # noqa: BLE001
            pass
    chain_file = HOMEPAGE_INDUSTRIES_DIR / spec["chain_file"]
    if chain_file.exists():
        try:
            return _build_chain_entry_from_chain_json(spec, chain_file)
        except Exception:  # noqa: BLE001
            pass
    return None


def _match_in_chain_catalog(
    catalog: dict[str, Any] | None,
    *,
    stock_code: str,
    full_name: str,
    short_name: str,
) -> dict[str, Any] | None:
    """按 股票代码 → 工商全称 → 简称 在目标产业链目录中精确匹配环节与元信息。"""
    if not catalog:
        return None
    sc = str(stock_code or "").strip().split(".")[0]
    if sc and sc in catalog["by_stock"]:
        return catalog["by_stock"][sc]
    nf = normalize_company_name(full_name)
    if nf and nf in catalog["by_name"]:
        return catalog["by_name"][nf]
    ns = normalize_company_name(short_name)
    if ns:
        if ns in catalog["by_name"]:
            return catalog["by_name"][ns]
        if ns in catalog["by_alias"]:
            return catalog["by_alias"][ns]
    return None


def _infer_exchange(stock_code: str, stock_symbol: str) -> str:
    sym = str(stock_symbol or "").upper()
    if sym.endswith(".SH"):
        return "上交所"
    if sym.endswith(".SZ"):
        return "深交所"
    if sym.endswith(".BJ"):
        return "北交所"
    if sym.endswith(".HK"):
        return "港交所"
    sc = str(stock_code or "").strip()
    if sc.startswith(("60", "68")):
        return "上交所"
    if sc.startswith(("00", "30")):
        return "深交所"
    if sc.startswith(("4", "8", "9")):
        return "北交所"
    return ""


def _build_company_item(
    parsed: dict[str, Any],
    *,
    display_name: str,
    chain_code: str,
    catalog: dict[str, Any] | None,
    zip_name: str,
) -> tuple[str, dict[str, Any]]:
    """把单份解析结果装配为 replace_chain_workbooks 所需的写入项及去重键。"""
    base_name = Path(display_name.replace("\\", "/")).name
    stock_code = str(parsed.get("stockCode") or "").strip().split(".")[0]
    stock_symbol = str(parsed.get("stockSymbol") or "").strip() or None
    title_name = str(parsed.get("companyTitle") or "").strip()
    short_hint = str(parsed.get("shortNameHint") or "").strip()

    full_name = title_name or short_hint or Path(base_name).stem
    short_name = short_hint or title_name or full_name

    # 如果简称提示比全称还长或完全相同，保持合理简称
    if short_name == full_name and len(full_name) > 12 and short_hint and len(short_hint) < len(full_name):
        short_name = short_hint

    matched = _match_in_chain_catalog(
        catalog, stock_code=stock_code, full_name=full_name, short_name=short_name
    )

    credit_code = None
    region = ""
    board = ""
    level1_seg = ""
    level2_seg = ""
    tier = "上市企业"
    source_list = zip_name or base_name

    if matched:
        credit_code = matched.get("credit_code") or None
        region = matched.get("region") or ""
        board = matched.get("board") or ""
        level1_seg = matched.get("level1") or ""
        level2_seg = matched.get("level2") or ""
        tier = matched.get("tier") or "上市企业"
        if not stock_code and matched.get("stock_code"):
            stock_code = matched["stock_code"]
        if not title_name and matched.get("full_name"):
            full_name = matched["full_name"]
        # 若目录里有简洁简称且原 short_name 是长全称，采用更短的简称
        aliases = matched.get("aliases") or []
        if aliases and (not short_hint or short_name == full_name):
            shorter = min(aliases, key=len)
            if shorter and len(shorter) < len(short_name):
                short_name = shorter

    # 兜底清理股票代码格式
    if stock_code and not re.fullmatch(r"\d{5,6}", stock_code):
        m = re.search(r"(\d{6})", stock_code)
        stock_code = m.group(1) if m else ""

    dedup_key = f"sc:{stock_code}" if stock_code else f"nm:{normalize_company_name(full_name)}"
    item = {
        "parsed": parsed,
        "fileName": base_name,
        "company_meta": {
            "short_name": short_name,
            "full_name": full_name,
            "credit_code": credit_code,
            "stock_code": stock_code or None,
            "stock_symbol": stock_symbol,
            "exchange": _infer_exchange(stock_code, stock_symbol or ""),
            "board": board,
            "is_listed": bool(stock_code),
            "region": region,
        },
        "membership": {
            "chain_code": chain_code,
            "level1_segment": level1_seg,
            "level2_segment": level2_seg,
            "level3_segment": "",
            "tier": tier,
            "source_list": source_list,
        },
    }
    return dedup_key, item


class FinReportZipImportManager:
    """线程安全的财报 ZIP 异步批量替换任务管理器。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._active_by_chain: dict[str, str] = {}

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(str(job_id))
            if not job:
                return None
            return {
                **job,
                "skippedFiles": list(job["skippedFiles"]),
                "errors": list(job["errors"]),
                "result": dict(job["result"]) if job.get("result") else None,
            }

    def start_zip_replace_from_file(
        self,
        chain_raw: str,
        tmp_path: Path,
        *,
        zip_name: str,
        zip_size: int,
        zip_sha: str,
        finreport_store: FinReportStore,
        atlas_db_path: Path | None = None,
        atlas_store: Any = None,
    ) -> dict[str, Any]:
        """从已流式落盘的临时 ZIP 文件启动后台整链批量替换（接管并保证最终清理 tmp_path）。"""
        tmp_file = Path(tmp_path)
        chain_code = normalize_chain_code(chain_raw)
        if chain_code not in CHAIN_SPECS_BY_CODE:
            tmp_file.unlink(missing_ok=True)
            raise ValueError(f"当前产业链（{chain_raw or '未指定'}）暂不支持财报批量导入")
        if zip_size <= 0 or not tmp_file.exists():
            tmp_file.unlink(missing_ok=True)
            raise ValueError("上传的 ZIP 文件为空")
        if zip_size > MAX_ZIP_UPLOAD_BYTES:
            tmp_file.unlink(missing_ok=True)
            raise ValueError(f"ZIP 文件过大（上限 {MAX_ZIP_UPLOAD_BYTES // (1024 * 1024)} MB）")
        if not zipfile.is_zipfile(tmp_file):
            tmp_file.unlink(missing_ok=True)
            raise ValueError("上传的文件不是有效的 ZIP 压缩包")

        spec = CHAIN_SPECS_BY_CODE[chain_code]
        job_id = uuid.uuid4().hex[:16]

        with self._lock:
            existing_id = self._active_by_chain.get(chain_code)
            if existing_id and self._jobs.get(existing_id, {}).get("status") == "running":
                tmp_file.unlink(missing_ok=True)
                raise RuntimeError(f"{spec['short_name']}产业链已有导入任务正在执行，请稍候完成后再试")

            job: dict[str, Any] = {
                "jobId": job_id,
                "chainCode": chain_code,
                "chainName": spec["name"],
                "shortName": spec["short_name"],
                "fileName": zip_name or f"{spec['short_name']}财报.zip",
                "fileSize": int(zip_size),
                "status": "running",  # running | done | error
                "phase": "scanning",  # scanning | parsing | saving | done | error
                "total": 0,
                "processed": 0,
                "succeeded": 0,
                "skipped": 0,
                "failed": 0,
                "currentFile": "正在扫描压缩包目录…",
                "skippedFiles": [],
                "errors": [],
                "error": "",
                "result": None,
                "startedAt": utc_now(),
                "finishedAt": "",
            }
            self._jobs[job_id] = job
            self._active_by_chain[chain_code] = job_id
            self._prune_old_jobs_locked()
            snapshot = self._snapshot_locked(job_id)

        worker = threading.Thread(
            target=self._run_worker,
            kwargs={
                "job_id": job_id,
                "tmp_path": tmp_file,
                "chain_code": chain_code,
                "zip_name": job["fileName"],
                "zip_size": int(zip_size),
                "zip_sha": str(zip_sha or ""),
                "finreport_store": finreport_store,
                "atlas_db_path": atlas_db_path,
                "atlas_store": atlas_store,
            },
            daemon=True,
        )
        worker.start()
        return snapshot

    def start_zip_replace(
        self,
        chain_raw: str,
        zip_bytes: bytes,
        *,
        zip_name: str,
        finreport_store: FinReportStore,
        atlas_db_path: Path | None = None,
        atlas_store: Any = None,
    ) -> dict[str, Any]:
        chain_code = normalize_chain_code(chain_raw)
        if chain_code not in CHAIN_SPECS_BY_CODE:
            raise ValueError(f"当前产业链（{chain_raw or '未指定'}）暂不支持财报批量导入")
        if not zip_bytes:
            raise ValueError("上传的 ZIP 文件为空")
        if len(zip_bytes) > MAX_ZIP_UPLOAD_BYTES:
            raise ValueError(f"ZIP 文件过大（上限 {MAX_ZIP_UPLOAD_BYTES // (1024 * 1024)} MB）")

        tmp_dir = get_upload_tmp_dir(finreport_store)
        tmp_fd, tmp_path_str = tempfile.mkstemp(
            prefix=f"finreport_{chain_code}_", suffix=".zip", dir=str(tmp_dir)
        )
        tmp_path = Path(tmp_path_str)
        try:
            with os.fdopen(tmp_fd, "wb") as f:
                f.write(zip_bytes)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

        return self.start_zip_replace_from_file(
            chain_raw,
            tmp_path,
            zip_name=zip_name,
            zip_size=len(zip_bytes),
            zip_sha=hashlib.sha256(zip_bytes).hexdigest(),
            finreport_store=finreport_store,
            atlas_db_path=atlas_db_path,
            atlas_store=atlas_store,
        )

    def _snapshot_locked(self, job_id: str) -> dict[str, Any]:
        job = self._jobs[job_id]
        return {
            **job,
            "skippedFiles": list(job["skippedFiles"]),
            "errors": list(job["errors"]),
            "result": dict(job["result"]) if job.get("result") else None,
        }

    def _prune_old_jobs_locked(self) -> None:
        if len(self._jobs) <= MAX_RETAINED_JOBS:
            return
        finished = [
            (j.get("finishedAt") or j.get("startedAt") or "", jid)
            for jid, j in self._jobs.items()
            if j.get("status") != "running"
        ]
        finished.sort()
        while len(self._jobs) > MAX_RETAINED_JOBS and finished:
            _, oldest_id = finished.pop(0)
            self._jobs.pop(oldest_id, None)

    def _update(self, job_id: str, **fields: Any) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job.update(fields)

    def _run_worker(
        self,
        *,
        job_id: str,
        tmp_path: Path,
        chain_code: str,
        zip_name: str,
        zip_size: int,
        zip_sha: str,
        finreport_store: FinReportStore,
        atlas_db_path: Path | None,
        atlas_store: Any = None,
    ) -> None:
        spec = CHAIN_SPECS_BY_CODE[chain_code]
        try:
            catalog = _load_target_chain_catalog(
                chain_code, atlas_db_path, atlas_store=atlas_store
            )

            with zipfile.ZipFile(tmp_path, "r") as zf:
                candidates: list[tuple[zipfile.ZipInfo, str]] = []
                for info in zf.infolist():
                    display_name = _decode_zip_member_name(info)
                    if _is_candidate_xlsx(display_name):
                        candidates.append((info, display_name))

                if len(candidates) > MAX_ZIP_XLSX_FILES:
                    self._update(
                        job_id,
                        status="error",
                        phase="error",
                        total=len(candidates),
                        error=(
                            f"压缩包内 Excel 数量过多（{len(candidates)} 个，上限 {MAX_ZIP_XLSX_FILES} 个），"
                            "已拦截以保护内存，原数据未变动。"
                        ),
                        currentFile="",
                        finishedAt=utc_now(),
                    )
                    return

                self._update(
                    job_id,
                    phase="parsing",
                    total=len(candidates),
                    currentFile=(
                        f"发现 {len(candidates)} 个 Excel 文件，开始解析…"
                        if candidates
                        else "压缩包内未发现 .xlsx 文件"
                    ),
                )

                parsed_by_key: dict[str, dict[str, Any]] = {}
                skipped = 0
                failed = 0
                skipped_files: list[str] = []
                errors: list[dict[str, str]] = []
                cumulative_uncompressed = 0

                for idx, (info, display_name) in enumerate(candidates, start=1):
                    base_name = Path(display_name.replace("\\", "/")).name
                    self._update(job_id, currentFile=base_name)
                    if info.file_size > MAX_SINGLE_XLSX_UNCOMPRESSED_BYTES:
                        failed += 1
                        if len(errors) < MAX_REPORTED_ITEMS:
                            errors.append(
                                {
                                    "file": base_name,
                                    "error": (
                                        f"单文件解压体积过大（{info.file_size // (1024 * 1024)} MB，"
                                        f"上限 {MAX_SINGLE_XLSX_UNCOMPRESSED_BYTES // (1024 * 1024)} MB），已跳过"
                                    ),
                                }
                            )
                        self._update(
                            job_id,
                            processed=idx,
                            succeeded=len(parsed_by_key),
                            skipped=skipped,
                            failed=failed,
                            errors=list(errors),
                        )
                        continue

                    cumulative_uncompressed += int(info.file_size or 0)
                    if cumulative_uncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES:
                        self._update(
                            job_id,
                            status="error",
                            phase="error",
                            processed=idx,
                            succeeded=len(parsed_by_key),
                            skipped=skipped,
                            failed=failed,
                            error=(
                                f"压缩包总解压体积超过上限（{MAX_TOTAL_UNCOMPRESSED_BYTES // (1024 * 1024)} MB），"
                                "已中止导入防压缩炸弹，原数据未变动。"
                            ),
                            currentFile="",
                            finishedAt=utc_now(),
                        )
                        return

                    try:
                        raw = zf.read(info)
                        if len(raw) > MAX_SINGLE_XLSX_UNCOMPRESSED_BYTES:
                            raise ValueError("解压后的实际文件体积超过单文件安全上限")
                        parsed = parse_basic_workbook(raw, file_name=display_name)
                        if not parsed.get("bs") and not parsed.get("is") and not parsed.get("cf"):
                            raise NotFinReportWorkbookError("三大基础报表无有效数值")
                        dedup_key, item = _build_company_item(
                            parsed,
                            display_name=display_name,
                            chain_code=chain_code,
                            catalog=catalog,
                            zip_name=zip_name,
                        )
                        parsed_by_key[dedup_key] = item
                    except NotFinReportWorkbookError:
                        skipped += 1
                        if len(skipped_files) < MAX_REPORTED_ITEMS:
                            skipped_files.append(base_name)
                    except Exception as exc:  # noqa: BLE001
                        failed += 1
                        if len(errors) < MAX_REPORTED_ITEMS:
                            errors.append({"file": base_name, "error": str(exc)})

                    self._update(
                        job_id,
                        processed=idx,
                        succeeded=len(parsed_by_key),
                        skipped=skipped,
                        failed=failed,
                        skippedFiles=list(skipped_files),
                        errors=list(errors),
                    )

            items = list(parsed_by_key.values())
            if not items:
                self._update(
                    job_id,
                    status="error",
                    phase="error",
                    error="压缩包中未解析到任何标准五页基础财报分析表，原数据未变动。",
                    currentFile="",
                    finishedAt=utc_now(),
                )
                return

            self._update(
                job_id,
                phase="saving",
                currentFile=f"正在整链替换写入 {len(items)} 家企业财报并执行勾稽校验…",
            )

            # 如目标链骨架在 finreport.db 中尚未初始化，顺带用当前链目录补齐
            if catalog and not any(ch["code"] == chain_code for ch in finreport_store.stats()["chains"]):
                finreport_store.upsert_chain(
                    chain_code,
                    atlas_group_id=spec["atlas_group_id"],
                    name=spec["name"],
                    short_name=spec["short_name"],
                    en_label=spec["en_label"],
                    tagline=spec["tagline"],
                    color_token=spec["color_token"],
                    status="active",
                    pool_total=catalog.get("pool_total", 0),
                    listed_target=catalog.get("listed_target", 0),
                    sort_order=spec["sort_order"],
                )
                if catalog.get("levels"):
                    finreport_store.replace_chain_skeleton(chain_code, catalog["levels"])

            res = finreport_store.replace_chain_workbooks(
                chain_code,
                items,
                chain_meta={
                    "atlas_group_id": spec["atlas_group_id"],
                    "name": spec["name"],
                    "short_name": spec["short_name"],
                    "en_label": spec["en_label"],
                    "tagline": spec["tagline"],
                    "color_token": spec["color_token"],
                    "sort_order": spec["sort_order"],
                },
                zip_file_name=zip_name,
                zip_file_size=zip_size,
                zip_file_sha256=zip_sha,
                skipped_count=skipped,
                failed_count=failed,
                operator="admin_zip_replace",
            )
            self._update(
                job_id,
                status="done",
                phase="done",
                succeeded=res["companyCount"],
                currentFile="",
                result=res,
                finishedAt=utc_now(),
            )
        except Exception as exc:  # noqa: BLE001
            self._update(
                job_id,
                status="error",
                phase="error",
                error=f"导入失败：{exc}",
                currentFile="",
                finishedAt=utc_now(),
            )
        finally:
            tmp_path.unlink(missing_ok=True)
            with self._lock:
                if self._active_by_chain.get(chain_code) == job_id:
                    self._active_by_chain.pop(chain_code, None)
