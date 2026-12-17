"""政策整包导入器（ZIP：Excel 台账 + PDF 原件，整库原子替换）。

参照 finreport_zip_importer 的后台 job 机制，但更简单：
- 一个 ZIP 内含 1 个政策台账 Excel（.xlsx/.xls）+ 若干 PDF；
- 台账一行一条政策，中文表头映射到 policy.db 的 17 字段；
- PDF 按「文件名」列配对（取 basename，兼容台账里带目录的写法）；
- 全部解析通过后再单事务替换整库（policies + policy_pdfs），中途失败原库不动。

用户口径：已到期的政策不收；无原文 PDF 的不收（宁缺毋滥）。
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import tempfile
import threading
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from compat import safe_unlink

MAX_ZIP_UPLOAD_BYTES = 256 * 1024 * 1024
MAX_POLICY_ROWS = 5000
MAX_REPORTED_ITEMS = 30
MAX_RETAINED_JOBS = 20

LEVEL_LABEL_TO_KEY = {
    "国家顶层政策": 1,
    "区域监管细则": 2,
    "省市落地配套": 3,
    "配套金融政策": 4,
}

# 台账中文表头 → policy payload 字段。带 * 的列名做去除后匹配。
HEADER_MAP = {
    "所属赛道": "chain",
    "记录编号": "id",
    "发文层级": "level",
    "政策标题": "title",
    "发文单位": "issuer",
    "文号": "docNo",
    "发文年份": "year",
    "政策性质": "nature",
    "授信用途": "usage",
    "时效状态": "timing",
    "属地省市": "regions",
    "地级市": "city",
    "政策简要解读": "brief",
    "政策要点": "points",
    "授信提示": "credit",
    "适用业务场景": "scenes",
    "口径边界与风险提示": "clauses",
    "官网来源链接": "source",
    "PDF文件名": "pdf",
}
# 这些列只留痕不上页面，忽略。
IGNORE_HEADERS = {"原文获取方式", "证据来源页码"}

EXPIRED_WORDS = ("已到期", "已失效", "已废止")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _clean_header(value: Any) -> str:
    s = str(value or "").strip()
    return re.sub(r"^\*\s*", "", s).strip()


def _split_list(value: Any, sep: str = "\n") -> list[str]:
    if value is None:
        return []
    if isinstance(value, list):
        return [str(x).strip() for x in value if str(x).strip()]
    text = str(value).strip()
    if not text:
        return []
    return [x.strip() for x in re.split(sep, text) if x.strip()]


def _basename(name: str) -> str:
    return str(name or "").strip().replace("\\", "/").rsplit("/", 1)[-1]


def _decode_zip_member_name(info: zipfile.ZipInfo) -> str:
    """修复 CP437 误解码的中文文件名。"""
    name = info.filename
    if info.flag_bits & 0x800:
        return name
    try:
        return name.encode("cp437").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return name


def _is_ledger(name: str) -> bool:
    low = name.lower()
    if not low.endswith((".xlsx", ".xls")):
        return False
    base = _basename(name)
    return not base.startswith("~$")


def _is_pdf(name: str) -> bool:
    return _basename(name).lower().endswith(".pdf") and not _basename(name).startswith("~$")


class PolicyZipImportError(ValueError):
    pass


class PolicyZipImportManager:
    """政策整包导入任务管理器：每个 job 后台线程解析 + 原子替换。"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._active_job_id: str | None = None

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(str(job_id))
            return dict(job) if job else None

    def has_active(self) -> bool:
        with self._lock:
            if self._active_job_id and self._jobs.get(self._active_job_id, {}).get("status") == "running":
                return True
            return False

    def start_from_file(
        self,
        tmp_path: Path,
        *,
        zip_name: str,
        zip_size: int,
        zip_sha: str,
        policy_store: Any,
        on_done: Any = None,
    ) -> dict[str, Any]:
        if self.has_active():
            raise RuntimeError("已有政策导入任务正在进行，请等待完成")
        job_id = uuid.uuid4().hex[:16]
        job: dict[str, Any] = {
            "jobId": job_id,
            "status": "running",
            "phase": "uploading",
            "fileName": zip_name,
            "fileSize": zip_size,
            "sha256": zip_sha,
            "total": 0,
            "processed": 0,
            "succeeded": 0,
            "skipped": 0,
            "failed": 0,
            "currentFile": "",
            "errors": [],
            "skippedFiles": [],
            "result": None,
            "error": "",
            "startedAt": utc_now(),
            "finishedAt": "",
        }
        with self._lock:
            self._jobs[job_id] = job
            self._active_job_id = job_id
            self._prune_locked()
        threading.Thread(
            target=self._run_worker,
            args=(job_id, tmp_path, policy_store, on_done),
            daemon=True,
        ).start()
        return self.get_job(job_id)  # type: ignore[return-value]

    def _prune_locked(self) -> None:
        if len(self._jobs) <= MAX_RETAINED_JOBS:
            return
        finished = [j for j in self._jobs.values() if j["status"] != "running"]
        finished.sort(key=lambda x: x["startedAt"])
        while len(self._jobs) > MAX_RETAINED_JOBS and finished:
            self._jobs.pop(finished.pop(0)["jobId"], None)

    def _update(self, job_id: str, **fields: Any) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                job.update(fields)

    def _run_worker(
        self, job_id: str, tmp_path: Path, policy_store: Any, on_done: Any = None
    ) -> None:
        try:
            with zipfile.ZipFile(tmp_path, "r") as zf:
                entries = zf.infolist()
                ledgers = [_decode_zip_member_name(i) for i in entries if _is_ledger(_decode_zip_member_name(i))]
                pdf_infos = [i for i in entries if _is_pdf(_decode_zip_member_name(i))]

                if not ledgers:
                    self._update(
                        job_id, status="error", phase="error",
                        error="压缩包内未找到政策台账 Excel（.xlsx）", finishedAt=utc_now(),
                    )
                    return
                if len(ledgers) > 1:
                    self._update(
                        job_id, status="error", phase="error",
                        error=f"压缩包内有多个台账 Excel（{len(ledgers)} 个），请只保留一个", finishedAt=utc_now(),
                    )
                    return

                # 读 PDF：basename -> bytes
                self._update(job_id, phase="parsing", currentFile="正在读取政策原文 PDF…", total=len(pdf_infos))
                pdfs: dict[str, bytes] = {}
                for idx, info in enumerate(pdf_infos, 1):
                    self._update(job_id, processed=idx, currentFile=_basename(_decode_zip_member_name(info)))
                    raw = zf.read(info)
                    pdfs[_basename(_decode_zip_member_name(info))] = raw

                # 可选：重点省市/城市排序配置（focus.json）。有就解析，没有则不动库内配置。
                # 格式：{"provinces": {"储能":[...], ...}, "cities": {"储能": {"广东":[...]}, ...}}
                focus_config = None
                focus_names = [_decode_zip_member_name(i) for i in entries
                               if _decode_zip_member_name(i).lower().endswith("focus.json")]
                if focus_names:
                    self._update(job_id, phase="parsing", currentFile="正在读取重点省市配置…")
                    try:
                        raw_focus = zf.read(next(i for i in entries
                                                 if _decode_zip_member_name(i) == focus_names[0]))
                        parsed = json.loads(raw_focus.decode("utf-8-sig"))
                        if isinstance(parsed, dict) and isinstance(parsed.get("provinces"), dict):
                            focus_config = parsed
                    except Exception:
                        focus_config = None  # 配置损坏则忽略，不影响政策入库

                # 解析台账
                self._update(job_id, phase="parsing", currentFile="正在解析政策台账…")
                ledger_name = ledgers[0]
                ledger_info = next(i for i in entries if _decode_zip_member_name(i) == ledger_name)
                rows_raw = zf.read(ledger_info)
                policies, skipped, skipped_files, errors = self._parse_ledger(rows_raw, pdfs)

                # 入库 PDF 的 key 必须与政策记录的 pdf 字段完全一致（前端按该名字下载）。
                # 台账里写 storage/xxx.pdf 时，policy.pdf 就是带前缀的名字，这里据 basename 取内容重新映射。
                final_pdfs: dict[str, bytes] = {}
                for pol in policies:
                    pname = str(pol.get("pdf") or "").strip()
                    if not pname:
                        continue
                    content = pdfs.get(_basename(pname))
                    if content is not None:
                        final_pdfs[pname] = content

            if not policies:
                self._update(
                    job_id, status="error", phase="error", skipped=skipped,
                    skippedFiles=skipped_files, errors=errors,
                    error="台账中未解析到任何有效政策（可能全部缺原文或已到期），原库未变动。",
                    finishedAt=utc_now(),
                )
                return

            self._update(
                job_id, phase="saving", skipped=skipped,
                currentFile=f"正在整库替换写入 {len(policies)} 条政策…",
            )
            res = policy_store.replace_all(policies, final_pdfs)
            # 整包携带 focus.json 时同步写入配置；没有则沿用库中原有配置（实现只换包不换代码）。
            if focus_config is not None and hasattr(policy_store, "set_meta"):
                policy_store.set_meta("focus_config", json.dumps(focus_config, ensure_ascii=False))
            self._update(
                job_id, status="done", phase="done", succeeded=len(policies),
                skipped=skipped, skippedFiles=skipped_files, errors=errors,
                currentFile="", result=res, finishedAt=utc_now(),
            )
            if callable(on_done):
                try:
                    on_done()
                except Exception:  # noqa: BLE001 —— 记录失败不影响导入结果
                    pass
        except PolicyZipImportError as exc:
            self._update(job_id, status="error", phase="error", error=str(exc), currentFile="", finishedAt=utc_now())
        except Exception as exc:  # noqa: BLE001
            self._update(job_id, status="error", phase="error", error=f"导入失败：{exc}", currentFile="", finishedAt=utc_now())
        finally:
            try:
                safe_unlink(tmp_path)
            except Exception:
                pass
            with self._lock:
                if self._active_job_id == job_id:
                    self._active_job_id = None

    def _parse_ledger(self, raw: bytes, pdfs: dict[str, bytes]):
        """解析台账 Excel，返回 (policies, skipped, skipped_files, errors)。"""
        try:
            import openpyxl
        except ImportError as exc:
            raise PolicyZipImportError(f"缺少 openpyxl：{exc}")

        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
        ws = wb.active

        rows = list(ws.iter_rows(values_only=True))
        if len(rows) < 2:
            raise PolicyZipImportError("台账只有表头，没有数据行")

        # 找表头行：前 5 行里匹配中文字段最多的一行
        header_idx, header_map, best = -1, {}, 0
        for i, row in enumerate(rows[:5]):
            mapping = {}
            for col, value in enumerate(row):
                h = _clean_header(value)
                if h in HEADER_MAP:
                    mapping[col] = HEADER_MAP[h]
            if len(mapping) > best:
                best, header_idx, header_map = len(mapping), i, mapping
        if header_idx < 0 or best < 3:
            raise PolicyZipImportError(
                "未找到政策台账表头（需包含「政策标题/所属赛道/发文层级」等中文列）"
            )

        policies: list[dict] = []
        skipped = 0
        skipped_files: list[str] = []
        errors: list[dict[str, str]] = []

        for row in rows[header_idx + 1:]:
            if all(v is None or str(v).strip() == "" for v in row):
                continue
            rec: dict[str, Any] = {}
            for col, field in header_map.items():
                rec[field] = row[col] if col < len(row) else None

            title = str(rec.get("title") or "").strip()
            if not title:
                skipped += 1
                continue

            timing = str(rec.get("timing") or "").strip()
            if any(w in timing for w in EXPIRED_WORDS):
                skipped += 1
                if len(skipped_files) < MAX_REPORTED_ITEMS:
                    skipped_files.append(f"{title}（{timing}）")
                continue

            level_raw = rec.get("level")
            level = LEVEL_LABEL_TO_KEY.get(str(level_raw or "").strip(), 0)
            if not level:
                # 兼容直接写数字的情况
                try:
                    level = int(str(level_raw).strip())
                except (ValueError, TypeError):
                    level = 1

            pdf_raw = str(rec.get("pdf") or "").strip().replace("\\", "/")
            pdf_base = _basename(pdf_raw)
            pdf_name = pdf_raw
            if pdf_raw:
                if pdf_base not in pdfs:
                    skipped += 1
                    if len(skipped_files) < MAX_REPORTED_ITEMS:
                        skipped_files.append(f"{title}（缺原文 {pdf_base}）")
                    continue
                pdf_name = pdf_raw if pdf_raw.endswith(".pdf") else pdf_base
            else:
                # 无 PDF 文件名：尝试按 记录编号 猜
                pass

            chain = str(rec.get("chain") or "").strip()
            pid = str(rec.get("id") or "").strip() or f"{chain or 'p'}-{len(policies) + 1}"

            item = {
                "id": pid,
                "chain": chain,
                "level": level,
                "issuer": str(rec.get("issuer") or "").strip(),
                "title": title,
                "docNo": str(rec.get("docNo") or "").strip(),
                "year": str(rec.get("year") or "").strip() or "2026",
                "nature": str(rec.get("nature") or "").strip() or "支持鼓励",
                "usage": str(rec.get("usage") or "").strip() or "合规底线",
                "brief": str(rec.get("brief") or "").strip(),
                "points": _split_list(rec.get("points"), "\n"),
                "credit": str(rec.get("credit") or "").strip(),
                "scenes": _split_list(rec.get("scenes"), "、"),
                "clauses": str(rec.get("clauses") or "").strip(),
                "source": str(rec.get("source") or "").strip(),
                "regions": _split_list(rec.get("regions"), "、"),
                "city": str(rec.get("city") or "").strip(),
                "pdf": pdf_name,
            }
            if not item["pdf"]:
                skipped += 1
                if len(skipped_files) < MAX_REPORTED_ITEMS:
                    skipped_files.append(f"{title}（无 PDF 文件名）")
                continue
            policies.append(item)

        wb.close()
        if len(policies) > MAX_POLICY_ROWS:
            raise PolicyZipImportError(f"政策条数 {len(policies)} 超过上限 {MAX_POLICY_ROWS}")
        return policies, skipped, skipped_files, errors
