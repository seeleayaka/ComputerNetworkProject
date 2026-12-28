"""Create the offline course submission with Python 3.9+ and no external packages."""

import argparse
import io
import re
import stat
import unicodedata
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_NAME = "学号+姓名"
SOURCE = "源程序"
RUNTIME = "可直接运行程序"
PROJECTS = (
    "Campus-RIP.pkt", "Campus-Failover.pkt", "Campus-Free.pkt",
    "Campus-Measure.pkt", "Campus-RIP-Teaching.pkt",
)
DOCUMENTS = ("README.md", "BUILD.md", "handbook.html", "handbook.pdf", "环境配置说明.txt")

# Only the public project directories and their delivery file types are eligible.
TYPES = {
    "config": {".txt"},
    "expansion": {".txt", ".md"},
    "evidence": {".csv", ".md"},
    "companion": {".html", ".js", ".css", ".svg", ".png"},
    "atlas": {".png", ".svg", ".cjs"},
    "tools": {".cjs", ".py"},
    "tests": {".cjs", ".py"},
}
PRIVATE = re.compile(
    r"(?:^|[._-])(?:private|personal|secret[s]?|credentials?|tokens?|passwords?|local|tmp|temp|"
    r"backup|debug|cache|logs?|screenshots?|playwright-report|test-results|node_modules)(?:[._-]|$)",
    re.IGNORECASE,
)
RESERVED = re.compile(r"CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]", re.IGNORECASE)


def checked_name(name):
    normalized = unicodedata.normalize("NFKC", name)
    if (not normalized or normalized != normalized.strip()
            or not any(c.isalnum() for c in normalized)
            or any(not (c.isalnum() or c in "+-_ ·") for c in normalized)
            or RESERVED.fullmatch(normalized)
            or len((name + ".zip").encode("utf-8")) > 255):
        raise ValueError("名称需为单个有效目录名，可用中文、字母、数字、加号、空格、中点、短横线和下划线")
    return name


def safe_type(path, predicate):
    # Reject Windows junctions and other reparse points as well as POSIX symlinks.
    info = path.lstat()
    skipped = stat.FILE_ATTRIBUTE_REPARSE_POINT | stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM
    return predicate(info.st_mode) and not (getattr(info, "st_file_attributes", 0) & skipped)


def walk(folder, suffixes):
    for item in sorted(folder.iterdir(), key=lambda p: p.name):
        if (item.name.startswith((".", "_", "~")) or PRIVATE.search(item.name)
                or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", item.name)
                or RESERVED.fullmatch(item.name.split(".")[0])):
            continue
        if safe_type(item, stat.S_ISDIR):
            yield from walk(item, suffixes)
        elif item.suffix in suffixes and safe_type(item, stat.S_ISREG):
            yield item


def files(root):
    for filename in PROJECTS + DOCUMENTS:
        item = root / filename
        if not safe_type(item, stat.S_ISREG) or not item.stat().st_size:
            raise ValueError("缺少有效的必需文件 " + filename)
        yield item, True
    for directory, suffixes in TYPES.items():
        folder = root / directory
        if not safe_type(folder, stat.S_ISDIR):
            raise ValueError("目录缺失或属于链接 " + directory)
        entries = list(walk(folder, suffixes))
        if not entries or (directory == "companion" and folder / "index.html" not in entries):
            raise ValueError("缺少必需内容 " + directory)
        for item in entries:
            runtime = directory not in {"tests", "tools"} and item.suffix != ".cjs"
            yield item, runtime


def build(root, out, name=DEFAULT_NAME):
    """Build both trees from one snapshot and publish the ZIP exclusively."""
    name = checked_name(name)
    root, out = Path(root).resolve(), Path(out).expanduser().resolve()
    if out.is_relative_to(root):
        raise ValueError("请将输出目录设在工程目录之外")
    target = out / (name + ".zip")
    if target.exists() or target.is_symlink():
        raise FileExistsError("压缩包已存在，请改用新名称或新目录 " + str(target))

    # Prepare and verify in memory before opening the destination. No staging tree is needed.
    buffer = io.BytesIO()
    seen = set()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item, runtime in files(root):
            relative = item.relative_to(root).as_posix()
            if relative.casefold() in seen:
                raise ValueError("文件名在 Windows 上冲突 " + relative)
            seen.add(relative.casefold())
            data = item.read_bytes()
            for section in (SOURCE, RUNTIME) if runtime else (SOURCE,):
                archive.writestr(f"{name}/{section}/{relative}", data)
    with zipfile.ZipFile(buffer) as archive:
        if archive.testzip() is not None:
            raise ValueError("压缩包校验失败")
    out.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as stream:
        stream.write(buffer.getbuffer())
    return target


def main():
    parser = argparse.ArgumentParser(description="生成课设提交 ZIP，保留源程序和可直接运行程序两份目录。")
    parser.add_argument("--name", default=DEFAULT_NAME, help="压缩包和顶层目录名称，默认使用占位名“学号+姓名”")
    parser.add_argument("--out", type=Path, required=True, help="输出目录，已存在的同名 ZIP 不会被覆盖")
    args = parser.parse_args()
    try:
        target = build(ROOT, args.out, args.name)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print("已生成并校验", target)


if __name__ == "__main__":
    main()
