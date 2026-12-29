"""Bounded local JSON reads shared by the CLI and read-only device viewer."""
from pathlib import Path

from .common import LIMITS, WireError, loads_json


def read_project(path: Path, library: Path | None = None) -> dict:
    """Use only a library explicitly supplied by the CLI. Never follow JSON paths."""
    project = read_json(path)
    if library is not None:
        project["protocols"] = read_json(library)
    return project


def read_json(path: Path, *, result=False) -> dict:
    limit = LIMITS["maxResultBytes" if result else "maxInputBytes"]
    label = "回放" if result else "工程"
    try:
        if not path.is_file():
            raise WireError(None, f"需要可读取的{label}文件")
        with path.open("rb") as source:
            data = source.read(limit + 1)
        if len(data) > limit:
            raise WireError(None, f"{label}文件超过 {limit} 字节", "LIMIT")
        return loads_json(data.decode("utf-8-sig"))
    except (OSError, UnicodeDecodeError):
        raise WireError(None, f"无法读取 UTF-8 {label}文件") from None
