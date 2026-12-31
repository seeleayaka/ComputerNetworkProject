"""Opt-in: compare each reviewed lab project on disk to the actual Windows app."""
import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from tests.core.lab_cases import outputs
from tests.core.recheck_service import desktop, request, session


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", required=True, type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--browser", action="store_true")
    parser.add_argument("--port", type=int, default=59479)
    args = parser.parse_args()
    if not 49152 <= args.port <= 65535:
        parser.error("请使用独立的本机测试端口")
    args.out.mkdir(parents=True, exist_ok=True)
    records = dict(outputs())
    with TemporaryDirectory(dir=args.out) as scratch, desktop(args.exe.resolve(), Path(scratch), args.port):
        if args.browser:
            subprocess.run(["node", "tests/studio/lab-browser.mjs", "--running"],
                           env=dict(os.environ, STUDIO_TEST_PORT=str(args.port)), check=True, timeout=240)
        count = 0
        with session() as ws:
            for name, archive in records.items():
                m = archive["message"]
                actual = request(ws, m["runId"], project=archive["project"])
                expected = m["payload"]
                # The reviewed source and the packaged assembly have distinct labels.
                if expected["build"] != "test-extensions" or actual["build"] != "protocols-v1":
                    raise AssertionError(f"{name} 装配标识不符")
                if dict(expected, build=actual["build"]) != actual:
                    diff = sorted(k for k in set(expected) | set(actual) if expected.get(k) != actual.get(k))
                    raise AssertionError(f"{name} 与源码结果不同 {diff}")
                m["payload"] = actual
                count += len(actual["events"])
                print(name, len(actual["events"]), flush=True)
                for kind, obj in (("project", archive["project"]), ("replay", archive)):
                    with (args.out / f"{name}.{kind}.json").open("x", encoding="utf-8", newline="\n") as out:
                        json.dump(obj, out, ensure_ascii=False, separators=(",", ":"))
                        out.write("\n")
    print(f"Windows 版与源码一致，共 {len(records)} 项、{count} 条事件")


if __name__ == "__main__":
    main()
