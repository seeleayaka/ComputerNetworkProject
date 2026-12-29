"""Build and smoke-test the Windows D2 onedir application from a source checkout."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import mkdtemp

from netsim.hardware import CONTRACTS
from netsim.wire import loads_json, validate_message

ROOT = Path(__file__).resolve().parents[1]
NAME = "NetworkLab-D2"


def _copy_examples(target):
    examples = CONTRACTS / "examples"
    project = loads_json((examples / "lan3.project.json").read_text("utf-8"))
    target.mkdir()
    shutil.copyfile(examples / "lan3.project.json", target / "learn.json")
    project["programs"][0]["source"] = (examples / "bridge-flood.py").read_text("utf-8")
    (target / "flood.json").write_text(
        json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )


def _smoke(app):
    def run(*args):
        return subprocess.run([str(app), *args], cwd=app.parent, capture_output=True,
                              check=True, timeout=45).stdout

    run("check")
    results = []
    for name in ("learn", "flood", "learn"):
        # Only run the reviewed examples copied from this checkout.
        raw = run("run", f"examples/{name}.json", "--trusted-local")
        envelope = loads_json(raw.decode("utf-8"))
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
        results.append(payload)
    if results[0] != results[2]:
        raise RuntimeError("两轮标准工程的回放不一致")
    card = loads_json(run("inspect", "S1", "--project", "examples/learn.json").decode("utf-8"))
    if card["id"] != "S1" or card["state"] is not None:
        raise RuntimeError("设备查看器未正确读取未运行的工程")


def main():
    if sys.platform != "win32" or sys.version_info[:2] != (3, 12):
        raise SystemExit("请在 Windows 的 Python 3.12 开发环境中打包")
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    destination = Path(mkdtemp(prefix="portable-", dir=dist))
    work = ROOT / "build" / "pyinstaller-d2"
    work.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, PYINSTALLER_CONFIG_DIR=str(work / "config"), PYTHONUTF8="1")
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "--log-level", "WARN", "--onedir",
        "--name", NAME, "--specpath", str(work), "--workpath", str(work / "cache"),
        "--distpath", str(destination), "--add-data", f"{CONTRACTS}:contracts/v1",
        "--collect-submodules", "uvicorn", "--hidden-import", "websockets.server",
        "--hidden-import", "websockets.frames", "netsim/__main__.py",
    ], cwd=ROOT, env=env, check=True)
    folder = destination / NAME
    _copy_examples(folder / "examples")
    shutil.copyfile(ROOT / "docs/python-lab/portable.md", folder / "使用说明.md")
    _smoke(folder / f"{NAME}.exe")
    archive = shutil.make_archive(str(folder), "zip", root_dir=destination, base_dir=NAME)
    print(f"已通过学习、泛洪、再学习三轮计算和设备查看检查。压缩包位于 {archive}")


if __name__ == "__main__":
    main()
