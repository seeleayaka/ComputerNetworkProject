"""Assemble separate Windows runtime and source directories. No Git operations."""
import argparse
from enum import Enum
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import mkdtemp
from zipfile import ZIP_DEFLATED, ZipFile

from netsim.service.challenges import presets as challenge_presets
from netsim.service.scenarios import projects, standard_library
from netsim.service.studies import presets as study_presets
from netsim.wire import loads_json, validate_message

ROOT = Path(__file__).resolve().parents[1]
NAME = "NetworkLab"
_BACKEND = {".py", ".json", ".md"}
_WEB = {".html", ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
        ".json", ".svg", ".png", ".ico", ".webp", ".woff", ".woff2", ".md"}


class Bundle(Enum):
    CORE = "NetworkLab-Core"
    PROTOCOLS = "NetworkLab-Protocols"
    INTEGRATED = "NetworkLab-Integration"


def _copy_tree(source, target, suffixes):
    """Stage only distributable files. Skip caches, local settings and links."""
    if not source.is_dir() or source.is_symlink() or source.is_junction():
        raise ValueError(f"缺少独立的源码目录 {source.name}")
    for folder, dirs, files in source.walk():
        dirs[:] = [name for name in dirs
                   if not name.startswith(".") and name not in {"__pycache__", "node_modules", "dist", "build"}
                   and not (folder / name).is_symlink() and not (folder / name).is_junction()]
        for name in files:
            path = folder / name
            if name.startswith(".") or path.is_symlink() or path.suffix.lower() not in suffixes:
                continue
            destination = target / path.relative_to(source)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, destination)


def _check_integration(root, bundle=Bundle.INTEGRATED, *, runtime=False):
    base = root / "_internal" if runtime else root
    required = ["protocols/__init__.py"]
    if bundle is Bundle.INTEGRATED:
        required.append("studio/dist/index.html")
    missing = [name for name in required if not (base / name).is_file()]
    if next(projects(root / "scenarios"), None) is None:
        missing.append("scenarios/ 中通过 check 预检的 v1 JSON 工程")
    if missing:
        raise ValueError("集成联调包还缺少 " + "、".join(missing))


def _source(root, target, bundle=Bundle.CORE):
    for directory in ("netsim", "contracts/v1", "contracts/v2", "tests/core", "docs/python-lab"):
        suffixes = _BACKEND | {".mjs"} if directory == "tests/core" else _BACKEND
        _copy_tree(root / directory, target / directory, suffixes)
    shutil.copyfile(root / "requirements-dev.lock", target / "requirements-dev.lock")
    # The same guide lives in docs on GitHub and at the source root in a ZIP.
    # Relocate only explicit sibling links when making the root copy.
    guide = (target / "docs/python-lab/source.md").read_text(encoding="utf-8")
    (target / "环境及配置说明.md").write_text(guide.replace("](./", "](docs/python-lab/"),
                                         encoding="utf-8", newline="\n")
    if bundle is not Bundle.CORE:
        for directory in ("protocols", "scenarios"):
            _copy_tree(root / directory, target / directory, _BACKEND)
        if (root / "tests/protocols").is_dir():
            _copy_tree(root / "tests/protocols", target / "tests/protocols", _BACKEND)
    if bundle is Bundle.INTEGRATED:
        _copy_tree(root / "studio", target / "studio", _WEB)
        if (root / "tests/studio").is_dir():
            _copy_tree(root / "tests/studio", target / "tests/studio", _WEB | _BACKEND)


def _runtime_assets(source, folder, bundle=Bundle.CORE):
    examples = source / "contracts/v1/examples"
    target = folder / "examples"
    target.mkdir()
    _copy_tree(source / "contracts/v1/protocols", target / "protocols", _BACKEND)
    _copy_tree(source / "contracts/v1/experiments", target / "experiments", _BACKEND)
    for filename, label in (("lan3", "learn"), ("direct", "direct"), ("campus", "campus")):
        shutil.copyfile(examples / f"{filename}.project.json", target / f"{label}.json")
    project = loads_json((target / "learn.json").read_text("utf-8"))
    project["programs"][0]["source"] = (examples / "bridge-flood.py").read_text("utf-8")
    (target / "flood.json").write_text(
        json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )
    shutil.copyfile(source / "docs/python-lab/portable.md", folder / "环境及配置说明.md")
    if bundle is not Bundle.CORE:
        # PyInstaller sets __file__ relative to _internal. The same package
        # lookup is used by the local worker and the source checkout.
        _copy_tree(source / "protocols", folder / "_internal/protocols", {".py", ".json"})
        library = standard_library(source / "scenarios")
        if library is not None:
            destination = folder / "scenarios/standard.library.json"
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(library, ensure_ascii=False, indent=2) + "\n",
                                   encoding="utf-8", newline="\n")
        for name, project in projects(source / "scenarios"):
            destination = folder / "scenarios" / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(project, ensure_ascii=False, separators=(",", ":")),
                                   encoding="utf-8")
        for key, _, item in study_presets(source / "scenarios"):
            destination = folder / "scenarios/studies" / f"{key}.study.json"
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(item, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        for entry, item in challenge_presets(source / "scenarios"):
            destination = folder / "scenarios/challenges" / (entry["id"] + ".challenge.json")
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(item, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if bundle is Bundle.INTEGRATED:
            _copy_tree(ROOT / "studio/dist", folder / "_internal/studio/dist", _WEB)
        _check_integration(folder, bundle, runtime=True)


def _smoke(app, scratch):
    def run(*args):
        proc = subprocess.run([str(app), *args], cwd=app.parent, capture_output=True,
                              check=True, timeout=45)
        return proc.stdout.decode("utf-8")

    run("check")
    for name, count in (("direct", 1), ("campus", 30)):
        preview = loads_json(run("check", f"examples/{name}.json"))
        if len(preview["packets"]) != count or preview["warnings"]:
            raise RuntimeError("跨网段装配预检不符")
    results = []
    for index, name in enumerate(("learn", "flood", "learn")):
        # Only run the reviewed LAN examples copied from this checkout.
        raw = run("run", f"examples/{name}.json", "--trusted-local")
        envelope = loads_json(raw)
        validate_message(envelope)
        payload = envelope["payload"]
        if envelope["type"] != "run.completed" or payload["build"] != "d2-lan-probe":
            raise RuntimeError("未得到同网段计算结果")
        events = payload["events"]
        ipv4 = {e["data"]["frameId"] for e in events if e["kind"] == "TX"
                and e["data"]["frameHex"][24:28] == "0800"}
        count = sum(e["kind"] == "RX" and e["nodeId"] == "C" and e["data"]["frameId"] in ipv4
                    for e in events)
        if count != (2 if name == "flood" else 0) or payload["metrics"]["delivered"] != 2:
            raise RuntimeError("学习和泛洪的收帧或交付计数不符")
        path = scratch / f"run-{index}.json"
        path.write_text(raw, encoding="utf-8")
        results.append(path)
    if not loads_json(run("compare", results[0], results[2]))["equal"]:
        raise RuntimeError("两轮标准工程的回放不一致")
    card = loads_json(run("inspect", "S1", "--project", "examples/learn.json",
                          "--replay", results[0], "--seq", "6"))
    if card["state"]["fdb"][0]["portId"] != "p2":
        raise RuntimeError("设备检查器没有还原首条 MAC 表记录")
    csv_file = scratch / "packets.csv"
    summary = loads_json(run("report", results[0], "--project", "examples/learn.json", "--csv", csv_file))
    if summary["metrics"]["delivered"] != 2 or len(csv_file.read_text("utf-8").splitlines()) != 3:
        raise RuntimeError("逐包报告不一致")


def _archive(folder, source, bundle=Bundle.CORE):
    label = bundle.value
    archive = folder.parent / f"{label}.zip"
    with ZipFile(archive, "x", ZIP_DEFLATED) as bundle:
        for directory, name in ((source, "源程序"), (folder, "可直接运行程序")):
            for path in sorted(directory.rglob("*")):
                relative = path.relative_to(directory)
                # Freezer analysis can import staged modules after the source
                # copy has already been filtered. Recheck at archive time.
                if (not path.is_file() or path.is_symlink()
                        or path.suffix.lower() in {".pyc", ".pyo", ".log"}
                        or any(p in {"__pycache__", ".venv", ".git", "node_modules"} for p in relative.parts)):
                    continue
                bundle.write(path, f"{label}/{name}/{relative.as_posix()}")
    return archive


def main():
    parser = argparse.ArgumentParser(description="打包 Windows x64 课设联调版", allow_abbrev=False)
    versions = parser.add_mutually_exclusive_group()
    versions.add_argument("--with-protocols", dest="bundle", action="store_const", const=Bundle.PROTOCOLS,
                          help="携带已审核的协议包和场景，无需前端构建")
    versions.add_argument("--integrated", dest="bundle", action="store_const", const=Bundle.INTEGRATED,
                          help="同时携带已审核的前端构建、协议包和场景")
    parser.set_defaults(bundle=Bundle.CORE)
    args = parser.parse_args()
    if sys.platform != "win32" or sys.version_info[:2] != (3, 12):
        raise SystemExit("请在 Windows 的 Python 3.12 开发环境中打包")
    if args.bundle is not Bundle.CORE:
        try:
            _check_integration(ROOT, args.bundle)
        except ValueError as exc:
            parser.error(str(exc))
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    destination = Path(mkdtemp(prefix="portable-", dir=dist))
    work = ROOT / "build" / "pyinstaller-core"
    work.mkdir(parents=True, exist_ok=True)
    source = destination / "源程序"
    _source(ROOT, source, args.bundle)
    env = dict(os.environ, PYINSTALLER_CONFIG_DIR=str(work / "config"), PYTHONUTF8="1",
               PYTHONDONTWRITEBYTECODE="1")
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "--log-level", "WARN", "--onedir",
        "--name", NAME, "--specpath", str(work), "--workpath", str(work / "cache"),
        "--distpath", str(destination), "--add-data", f"{source / 'contracts/v1'}:contracts/v1",
        "--add-data", f"{source / 'contracts/v2'}:contracts/v2",
        "--collect-submodules", "uvicorn", "--hidden-import", "websockets.server",
        "--hidden-import", "websockets.frames", "netsim/__main__.py",
    ], cwd=source, env=env, check=True)
    folder = destination / NAME
    _runtime_assets(source, folder, args.bundle)
    _smoke(folder / f"{NAME}.exe", Path(mkdtemp(prefix="smoke-", dir=work)))
    archive = _archive(folder, source, args.bundle)
    print(f"已核对装配、三轮同网段计算、设备回放与逐包报告。压缩包位于 {archive}")


if __name__ == "__main__":
    main()
