"""Verify real C callback snapshots against reviewed standalone programs."""
import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

from netsim.api import protocol_catalog
from netsim.report import report
from netsim.runner.roles import trial
from netsim.wire.calls import recorded_calls
from netsim.wire.files import read_json

ROOT = Path(__file__).resolve().parents[2]


def verify(command, out):
    project = read_json(ROOT / "scenarios/traffic.project.json")
    project["settings"]["captureInputs"] = True
    library = read_json(ROOT / "scenarios/standard.library.json")
    project["protocols"] = library
    source, result = out / "traffic.project.json", out / "traffic.json"
    source.write_text(json.dumps(project, ensure_ascii=False), "utf-8")

    def run(*args):
        subprocess.run([*command, *args], check=True, timeout=45)

    run("run", source, "--stack", "protocols", "--trusted-local", "--output", result)
    replay = read_json(result, result=True)
    summary = report(replay, project=project)
    calls = Counter()
    example = None
    for event in replay["payload"]["events"]:
        for p, role, callback, row, expected in recorded_calls(event["kind"], event["data"]):
            case = dict(protocol=p, role=role, callback=callback, inputs=row["inputs"])
            # Only the fixed reviewed library in scenarios/ is used here.
            standalone = trial(dict(protocols=library, case=case))
            if standalone["result"] != expected or standalone["programId"] != row["programId"]:
                raise ValueError(f"第 {event['seq']} 个事件与独立运行不符")
            calls[f"{p}.{role}.{callback}"] += 1
            if p == "arp" and callback == "on_resolve" and example is None:
                example = str(event["seq"])
    required = {f"{p}.{role}.{spec['callback']}"
                for p, roles in protocol_catalog()["protocols"].items()
                for role, specs in roles.items() for spec in specs}
    if set(calls) != required or not example:
        raise ValueError(f"整网缺少可复测的协议回调 {sorted(required - calls.keys())}")

    for part in ("case", "library", "result"):
        run("extract", result, "--project", source, "--seq", example, "--part", part,
            "--output", out / f"{part}.json")
    case = read_json(out / "case.json")
    case["inputs"]["target_ip"] = case["inputs"]["local_ip"]
    (out / "changed.json").write_text(json.dumps(case), "utf-8")
    for input_name in ("case", "changed"):
        run("protocol", "--library", out / "library.json", "--test", out / f"{input_name}.json",
            "--trusted-local", "--output", out / f"{input_name}.trial.json")
    original = read_json(out / "case.trial.json")["payload"]["result"]
    changed = read_json(out / "changed.trial.json")["payload"]["result"]
    if original != read_json(out / "result.json") or (original["action"], changed["action"]) != ("request", "skip"):
        raise ValueError("从整网回到独立测试时，ARP 单变量对照不符")
    return dict(counts=dict(sorted(calls.items())), echoes=summary["echoes"], original=original, changed=changed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--exe", type=Path)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True)
    command = [str(args.exe.resolve())] if args.exe else [sys.executable, "-m", "netsim"]
    data = verify(command, out)
    (out / "summary.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    print(f"复测 {sum(data['counts'].values())} 次，覆盖 {len(data['counts'])} 个回调，ARP 对照通过")


if __name__ == "__main__":
    main()
