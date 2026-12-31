"""Development-only rehearsal from committed files. Never fetch, switch or merge."""
import argparse
import csv
from io import BytesIO
import json
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import stat
import subprocess
import sys
from tempfile import mkdtemp
from zipfile import BadZipFile, ZipFile

from netsim.report import compare, packet_csv, report
from netsim.wire.files import read_json

ROOT = Path(__file__).resolve().parents[1]
OWNED = {
    "A": ("netsim", "contracts/v1", "contracts/v2", "tests/core", "docs/python-lab", "requirements-dev.lock"),
    "C": ("protocols", "scenarios", "tests/protocols"),
    "B": ("studio", "tests/studio"),
}
REQUIRED = {
    "A": ("netsim/__main__.py", "contracts/v1/project.schema.json", "tests/core/test_hardware.py",
          "docs/python-lab/source.md", "requirements-dev.lock"),
    "C": ("protocols/__init__.py", "tests/protocols/recheck.py"),
    "B": ("studio/package.json",),
}


def _git(root, *args):
    return subprocess.run(["git", *args], cwd=root, check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, timeout=60).stdout


def snapshot(root, role, ref):
    """Resolve a moving name only once, even if a fetch occurs during the run."""
    try:
        commit = _git(root, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()
    except subprocess.CalledProcessError:
        return dict(commit=None, paths=[], missing=["本地没有该提交"])
    tree = _git(root, "ls-tree", "-rz", "--name-only", commit, "--", *OWNED[role])
    files = set(tree.decode().split("\0"))
    paths = [p for p in OWNED[role] if p in files or any(f.startswith(p + "/") for f in files)]
    missing = [name for name in REQUIRED[role] if name not in files]
    if role == "C" and not any(f.startswith("scenarios/") and f.endswith(".project.json") for f in files):
        missing.append("scenarios/*.project.json")
    return dict(commit=commit, paths=paths, missing=missing)


def _versions(root, core, protocols=None, studio=None):
    """Pin a unified tree once. Only an A-only checkout needs the legacy branch defaults."""
    versions = {"A": snapshot(root, "A", core)}
    commit = versions["A"]["commit"]
    defaults = {"C": "origin/lab/protocols", "B": "origin/lab/studio"}
    local = {role: snapshot(root, role, commit) for role in defaults} if commit else {}
    unified = any(info["paths"] for info in local.values())
    for role, ref in (("C", protocols), ("B", studio)):
        if ref is not None:
            versions[role] = snapshot(root, role, ref)
        elif unified:
            # A partial unified tree must report missing files, never silently mix revisions.
            versions[role] = local[role]
        else:
            versions[role] = snapshot(root, role, defaults[role])
    return versions


def _unpack(archive, destination):
    """Only create ordinary files under the new directory, including on Windows."""
    with ZipFile(archive) as z:
        for entry in z.infolist():
            parts = entry.filename.rstrip("/").split("/")
            if (stat.S_ISLNK(entry.external_attr >> 16) or entry.orig_filename != entry.filename
                    or "\\" in entry.filename
                    or any(p in {"", ".", ".."} or p.lower() == ".git" or ":" in p
                           or p.endswith((" ", ".")) or PureWindowsPath(p).is_reserved() for p in parts)):
                raise ValueError(f"不支持的归档路径 {entry.filename!r}")
            if not entry.is_dir():
                path = destination.joinpath(*parts)
                path.parent.mkdir(parents=True, exist_ok=True)
                with z.open(entry) as source, path.open("xb") as target:
                    shutil.copyfileobj(source, target)


def _results(folder):
    with (folder / "summary.csv").open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    cases = {}
    for row in rows:
        name = row.get("case") or ""
        if not re.fullmatch("[A-Za-z0-9_-]+", name) or name in cases:
            raise ValueError("复测场景名无效或重复")
        cases[name] = row
    if not cases:
        raise ValueError("没有复测结果")
    return cases


def _check_row(name, row, run, counts):
    if (row.get("runId") != run["runId"] or any(str(v) != row.get(k) for k, v in counts.items())):
        raise ValueError(f"{name} 复测清单与回放不符")


def audit(source, portable=None):
    """Check replay against wiring, timing, selected programs and the independent run."""
    rows = _results(source)
    exe_rows = _results(portable) if portable is not None else None
    if exe_rows is not None and rows.keys() != exe_rows.keys():
        raise ValueError("源码与程序包的复测场景不同")
    summaries = {}
    for name, row in rows.items():
        project = read_json(source / f"{name}.project.json")
        run = read_json(source / f"{name}.json", result=True)
        summary = report(run, project=project)
        metrics = summary["metrics"]
        counts = {k: metrics[k] for k in ("sent", "delivered", "lost", "fragments")}
        if summary["build"] != "protocols-v1" or metrics != run["payload"]["metrics"] or metrics["pending"]:
            raise ValueError(f"{name} 需要完整的协议运行结果")
        _check_row(name, row, run, counts)
        if portable is not None:
            if read_json(portable / f"{name}.project.json") != project:
                raise ValueError(f"{name} 两版工程输入不同")
            other = read_json(portable / f"{name}.json", result=True)
            diff = compare(run, other)
            _check_row(name, exe_rows[name], other, counts)
            if not diff["equal"] or run["payload"] != other["payload"]:
                raise ValueError(f"{name} 两版回放不同，首处差异 {diff['path']}")
        (source / f"{name}.packets.csv").write_bytes(packet_csv(summary))
        summaries[name] = dict(**counts, events=len(run["payload"]["events"]))
    return summaries


def _check_studio(work, manifest, env):
    """Apply this driver's replay checks to the pinned B source and recorded inputs."""
    label = "工作台回放、协议选择与信任"
    manifest["step"] = label
    result = manifest["studioReplay"] = {"status": "failed"}
    print(f"\n{label}", flush=True)
    node = shutil.which("node")
    if not node:
        raise ValueError("工作台复核需要 Node.js")
    checker = ROOT / "tests/core/recheck_studio.mjs"
    proc = subprocess.run(
        (node, checker, work, "--integration"), cwd=work / "src", env=env,
        input=json.dumps(manifest).encode("utf-8"), stdout=subprocess.PIPE, timeout=120,
    )
    if proc.returncode not in (0, 1) or not proc.stdout.strip():
        raise ValueError("工作台复核未返回结果，请检查上方错误")
    summary = json.loads(proc.stdout)
    try:
        replays, checks = summary["replays"], summary["checks"]
        for stats in (replays, checks):
            if any(type(stats[key]) is not int for key in ("passed", "total")):
                raise ValueError("工作台复核计数无效")
        failures = summary["failures"]
        if not isinstance(failures, list) or not all(isinstance(name, str) for name in failures):
            raise ValueError("工作台复核失败清单无效")
    except (KeyError, TypeError) as exc:
        raise ValueError("工作台复核结果不完整") from exc
    if (replays["total"] != sum(len(manifest.get(k, {})) for k in ("cases", "roleCases", "deviceCases"))
            or checks["total"] < 4):
        raise ValueError("工作台复核数量与联调清单不符")
    result.update(replays=replays, checks=checks, failures=failures)
    print(f"回放与逐包 CSV {replays['passed']}/{replays['total']}，"
          f"协议与信任 {checks['passed']}/{checks['total']}，浏览器操作另验", flush=True)
    if proc.returncode or failures or any(r["passed"] != r["total"] for r in (replays, checks)):
        raise ValueError("工作台复核未通过。工程和回放已核对，可保留本轮目录单独复测前端")
    result["status"] = "verified"
    manifest["passed"].append(label)


def _verify(work, manifest, package):
    src = work / "src"
    env = dict(os.environ, PYTHONUTF8="1")
    for key in ("PYTHONHOME", "PYTHONPATH", "PYTHONOPTIMIZE"):
        env.pop(key, None)

    def run(label, *cmd):
        manifest["step"] = label
        print(f"\n{label}", flush=True)
        subprocess.run(cmd, cwd=src, env=env, check=True)
        manifest["passed"].append(label)

    py = (sys.executable, "-m")
    run("v1 样例", *py, "netsim.wire", "--check")
    run("内核与协议测试", *py, "pytest", "-q", "tests/core", "tests/protocols", "--tb=short")
    if (src / "tests/protocols/review_core.py").is_file():
        run("断链及丢片配对", *py, "tests.protocols.review_core", "--trusted-local")
    recheck = (*py, "tests.protocols.recheck", "--trusted-local")
    source = work / "source-results"
    run("协议对照", *recheck, "--out", source)
    roles = (*py, "tests.core.recheck_roles", "--trusted-local")
    role_source = work / "source-roles"
    role_portable = None
    with_roles = (src / "tests/core/recheck_roles.py").is_file()
    if with_roles:
        run("跨拓扑协议库和物理参数", *roles, "--out", role_source)
    with_devices = with_roles and (src / "tests/core/device_cases.py").is_file()
    device_source, device_portable = work / "source-devices", None
    if with_devices:
        run("本机选择与 408 五层联动", *roles, "--device-roles", "--out", device_source)
    layers = (*py, "tests.core.recheck_layers", "--trusted-local")
    with_layers = ((src / "tests/core/recheck_layers.py").is_file()
                   and (src / "scenarios/traffic.project.json").is_file())
    if with_layers:
        run("整网输入独立复测", *layers, "--out", work / "source-layers")
    studio = "B" in manifest["included"]
    if studio:
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        if not npm:
            raise ValueError("前端测试需要 npm")
        prefix = (npm, "--prefix", "studio")
        if (src / "studio/package-lock.json").is_file():
            run("离线安装前端依赖", *prefix, "ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund")
        run("前端测试", *prefix, "test")
        run("前端构建", *prefix, "run", "build")
        if not (src / "studio/dist/index.html").is_file():
            raise ValueError("缺少构建产物 studio/dist/index.html")
        evidence = src / "tests/studio/evidence.mjs"
        if with_layers and evidence.is_file():
            run("工作台复核分层回放和异常输入", "node", evidence, work / "source-layers")
    portable = None
    if package:
        run("Windows 打包", *py, "netsim.package", "--integrated" if studio else "--with-protocols")
        label = "NetworkLab-Integration" if studio else "NetworkLab-Protocols"
        archive, = (src / "dist").glob(f"portable-*/{label}.zip")
        manifest["archive"] = archive.relative_to(work).as_posix()
        _unpack(archive, work / "unpacked")
        exe = work / "unpacked" / label / "可直接运行程序/NetworkLab.exe"
        portable = work / "exe-results"
        run("解压版协议对照", *recheck, "--exe", exe, "--out", portable)
        if with_roles:
            role_portable = work / "exe-roles"
            run("解压版跨拓扑协议库", *roles, "--exe", exe, "--out", role_portable)
        if with_devices:
            device_portable = work / "exe-devices"
            run("解压版设备与五层联动", *roles, "--device-roles", "--exe", exe, "--out", device_portable)
        if with_layers:
            run("解压版整网输入独立复测", *layers, "--exe", exe, "--out", work / "exe-layers")
            if (read_json(work / "source-layers/summary.json")
                    != read_json(work / "exe-layers/summary.json")):
                raise ValueError("源码与解压版的协议复测结果不一致")
    manifest["step"] = "工程与回放核对"
    manifest["cases"] = audit(source, portable)
    if with_roles:
        manifest["roleCases"] = audit(role_source, role_portable)
    if with_devices:
        manifest["deviceCases"] = audit(device_source, device_portable)
    manifest["passed"].append(manifest["step"])
    manifest["recordingsStatus"] = "verified"
    if studio:
        _check_studio(work, manifest, env)


def main(argv=None, *, root=ROOT):
    parser = argparse.ArgumentParser(description="按本地 Git 提交组装，默认只列出版本和缺件", allow_abbrev=False)
    parser.add_argument("--core", default="HEAD")
    parser.add_argument("--protocols", help="指定协议版本。整版默认与内核同一提交，独立内核分支用 origin/lab/protocols")
    parser.add_argument("--studio", help="指定网页版本。整版默认与内核同一提交，独立内核分支用 origin/lab/studio")
    parser.add_argument("--with-studio", action="store_true", help="要求包含 B，缺少时停止")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--prepare", action="store_true", help="只导出选定版本的源码")
    action.add_argument("--verify", action="store_true", help="组装并复测")
    action.add_argument("--package", action="store_true", help="复测并核对 Windows 解压版")
    parser.add_argument("--trusted-local", action="store_true", help="已审阅选定提交、程序、场景及其脚本")
    args = parser.parse_args(argv)
    execute = args.verify or args.package
    if execute and not args.trusted_local:
        parser.error("运行前须审阅本地提交并指定 --trusted-local")
    included = ["A", "C", "B"] if args.with_studio else ["A", "C"]
    versions = _versions(root, args.core, args.protocols, args.studio)
    for role, version in versions.items():
        missing = "缺少 " + "、".join(version["missing"]) if version["missing"] else "入口齐全"
        print(role, version["commit"] or "提交不存在", missing, "（未纳入）" if role not in included else "")
    if any(versions[k]["missing"] for k in included):
        parser.error("所选版本缺件，请核对本地提交")
    if not (args.prepare or execute):
        return
    build = root / "build"
    build.mkdir(exist_ok=True)
    work = Path(mkdtemp(prefix="integration-", dir=build))
    print(f"本轮目录 {work}", flush=True)
    manifest = dict(included=included, versions=versions, status="failed", step="导出源码", passed=[])
    if args.with_studio:
        manifest.update(studioReplay={"status": "not-run"}, browserStatus="not-run")
    try:
        for role in included:
            info = versions[role]
            archive = _git(root, "archive", "--format=zip", info["commit"], "--", *info["paths"])
            _unpack(BytesIO(archive), work / "src")
        if execute:
            _verify(work, manifest, args.package)
        manifest["status"] = "verified" if execute else "prepared"
        manifest.pop("step")
    finally:
        (work / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", "utf-8")
    count = sum(len(manifest.get(k, {})) for k in ("cases", "roleCases", "deviceCases"))
    print("+".join(included), manifest["status"], f"共 {count} 组对照")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, BadZipFile, subprocess.SubprocessError) as error:
        raise SystemExit(f"联调中止，{error}") from None
