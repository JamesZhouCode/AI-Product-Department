"""Python 3.7 兼容的小工具函数。

无人值守内网环境使用 Python 3.7.9，而标准库里部分便利参数要到更高版本才有：
- `Path.unlink(missing_ok=True)` 需 3.8+；
- `tempfile.TemporaryDirectory(ignore_cleanup_errors=True)` 需 3.10+。

这里用标准库等价写法兜底，调用方保持原有语义不变。
"""

from __future__ import annotations

from pathlib import Path


def safe_unlink(path: "Path | str") -> None:
    """删除文件，文件不存在时静默返回（等价 `Path.unlink(missing_ok=True)`）。

    权限不足、目标是目录等其它错误仍按原样抛出。
    """
    try:
        Path(path).unlink()
    except FileNotFoundError:
        pass
