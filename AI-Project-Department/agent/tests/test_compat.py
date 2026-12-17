"""Python 3.7 兼容工具（compat.safe_unlink）行为单测。"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from compat import safe_unlink


class CompatSafeUnlinkTest(unittest.TestCase):
    def test_removes_existing_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "upload.zip"
            target.write_bytes(b"zip")
            safe_unlink(target)
            self.assertFalse(target.exists())

    def test_missing_file_is_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "missing.zip"
            safe_unlink(target)
            safe_unlink(str(target))

    def test_directory_still_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(OSError):
                safe_unlink(tmp)

    def test_no_py38_only_args_left_in_runtime_sources(self):
        """防止再把 missing_ok / ignore_cleanup_errors 这类 3.8+ 参数写回运行时代码。"""
        agent_dir = Path(__file__).resolve().parents[1]
        repo_root = agent_dir.parent
        hits: list[str] = []
        for folder in (agent_dir, repo_root / "tools"):
            for path in sorted(folder.rglob("*.py")):
                if "tests" in path.parts or path.name == "compat.py":
                    continue
                text = path.read_text(encoding="utf-8")
                if "missing_ok" in text or "ignore_cleanup_errors" in text:
                    hits.append(str(path.relative_to(repo_root)))
        self.assertEqual([], hits)
