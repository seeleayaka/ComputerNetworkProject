"""Verify real C callback snapshots against reviewed standalone programs."""
import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys

from netsim.api import protocol_catalog
from netsim.report import report
from netsim.runner.roles import trial
from netsim.wire import WireError, validate_message
from netsim.wire.calls import recorded_calls
from netsim.wire.files import read_json

ROOT = Path(__file__).resolve().parents[2]


def reject(message, error):
    try:
        validate_message(message)
    except WireError:
        return
    raise ValueError(error)


def check_preheat(command, out):
    """The ARP exchange can end before, at or after time zero."""
    checks = []
    for delay in (823, 824, 825):
        project = read_json(ROOT / "tests/core/fixtures/preheat-crossing.json")
        project["links"][0]["delayMs"] = delay
        project["protocols"] = read_json(ROOT / "scenarios/standard.library.json")
        source, result = out / f"warm-{delay}.project.json", out / f"warm-{delay}.json"
        source.write_text(json.dumps(project, ensure_ascii=False), "utf-8")
        subprocess.run([*command, "run", source, "--stack", "protocols", "--trusted-local",
                        "--output", result], check=True, timeout=45)
        message = read_json(result, result=True)
        probe, = report(message, project=project)["echoes"]
        if probe["rttMs"] != 2 * (delay + 21):
            raise ValueError("跨过零点的预热引入了额外延迟")
        if delay >= 824:
            decode, accept = message["payload"]["events"][:2]
            if (decode["parentSeq"] is not None or decode["data"]["callback"] != "on_decode"
                    or accept["data"]["callback"] != "on_reply" or accept["parentSeq"] != decode["seq"]
                    or accept["tMs"] != 2 * (delay + 1) - 1650):
                raise ValueError("缺少跨越零点的预热回复")
            accept["parentSeq"] = None
            reject(message, "误接受了与解码帧脱离的预热回复")
            accept["parentSeq"] = decode["seq"]
            accept["data"]["inputs"]["sender_ip"] = "172.19.10.2"
            reject(message, "跨越零点后未核对解码输入和 ARP 回复")
        checks.append(dict(delay=delay, rttMs=probe["rttMs"]))
    return checks


def check_directions(command, out):
    """Exercise both MTU bottlenecks and verify the cursor before any reply."""
    checks = []
    for drop in (None, "R2", "R3"):
        project = read_json(ROOT / "scenarios/traffic.project.json")
        next(p for n in project["nodes"] if n["id"] == "R3"
             for p in n["ports"] if p["id"] == "ppp23")["mtu"] = 620
        if drop:
            project["settings"]["dropOnce"] = dict(flowId="split", ordinal=1, nodeId=drop,
                                                   portId="ppp23", fragmentIndex=2)
        source = out / f"both-{drop}.project.json"
        source.write_text(json.dumps(project, ensure_ascii=False), "utf-8")
        result = out / f"both-{drop}.json"
        subprocess.run([*command, "run", source, "--stack", "protocols", "--trusted-local",
                        "--output", result], check=True, timeout=45)
        message = read_json(result, result=True)
        summary = report(message, project=project)
        probe = next(e for e in summary["echoes"] if e["flowId"] == "split")
        key = probe["traceId"]
        groups = {g["direction"]: g for g in summary["fragmentRx"] if g["traceId"] == key}
        gaps = {k: g["unseenRanges"] for k, g in groups.items()}
        expected = {"request": [[600, 1200]]} if drop == "R2" else {
            "request": [], "reply": [[600, 1200]] if drop == "R3" else []}
        if gaps != expected or probe["rttMs"] != (None if drop else 1000):
            raise ValueError(f"双向分片接收区间或回显耗时不符 {drop}")
        joins = [j for j in summary["reassembled"] if j["traceId"] == key]
        if len(joins) != sum(not ranges for ranges in expected.values()):
            raise ValueError("每个收到全片的方向应各自重组一次")
        for join in joins:
            actual = {row["seq"] for row in groups[join["direction"]]["receipts"]}
            linked = set(join["relatedSeq"]) | {join["parentSeq"]}
            if len(actual) != 3 or not actual <= linked:
                raise ValueError("重组事件缺少同方向的实际到达帧")
        if "reply" in groups:
            wrong = deepcopy(message)
            forward, reverse = [e["data"] for e in wrong["payload"]["events"]
                                if e["traceId"] == key and e["kind"] == "SPLIT"]
            second = reverse["headersOut"][1]
            reverse["headersOut"][1] = reverse["headersOut"][0]
            reject(wrong, "误接受了同一偏移的重复输出片")
            reverse["headersOut"][1] = second
            reverse["headerIn"] = forward["headerIn"]
            reject(wrong, "误接受了从去程复制来的分片首部")
            if drop is None:
                rejected = deepcopy(message)
                records = [e for e in rejected["payload"]["events"] if e["traceId"] == key]
                returned = next(e for e in records if e["kind"] == "ECHO" and e["data"]["phase"] == "returned")
                returned.update(kind="DROP", data=dict(reason="policy"))
                validate_message(rejected)
                joined = next(e for e in reversed(records) if e["kind"] == "REASSEMBLED")
                joined["data"]["relatedSeq"].pop(0)
                reject(rejected, "重组后丢弃仍须验证所有收片")
            first = groups["reply"]["receipts"][0]
            prefix = report(message, seq=first["seq"] - 1)
            reply = next(g for g in prefix["fragmentRx"] if g["traceId"] == key and g["direction"] == "reply")
            if reply["receipts"] or reply["unseenRanges"] != [[0, 1480]]:
                raise ValueError("回程片尚未到达时泄漏后续观测")
        checks.append(dict(drop=drop, gaps=gaps, phase=probe["phase"], rttMs=probe["rttMs"]))
    return checks


def check_experiments(command, out):
    """Use the same library as the full network. Compare every resolved input and result."""
    folder = ROOT / "contracts/v1/experiments"
    library = ROOT / "scenarios/standard.library.json"
    checks = {}
    peers = {"line-peer": "line", "ethernet-peer": "ethernet", "ppp-peer": "ppp",
             "ipv4-peer": "ipv4", "ipv4-pieces": "ipv4", "udp-peer": "udp", "dns-peer": "dns"}
    for name in ("arp", "ethernet", "ppp", "fragments", "missing", "modified", *peers):
        base = {"missing": "fragments", "modified": "ppp"}.get(name, name)
        experiment = read_json(folder / f"{base}.experiment.json")
        if name == "missing":
            # Model the absent middle piece. It is never fed to the receiver.
            experiment["steps"] = [s for s in experiment["steps"]
                                   if s["id"] not in ("frame2", "decode2", "receive2")]
            experiment["steps"][-1]["case"]["inputs"]["raw"]["$from"] = "receive1"
        if name == "modified":
            experiment["steps"][0]["case"]["inputs"]["payload"] = "007e7d00"
        path, result = out / f"{name}.experiment.json", out / f"{name}.steps.json"
        path.write_text(json.dumps(experiment, ensure_ascii=False), "utf-8")
        args = [] if experiment["protocols"]["programs"] else ["--library", library]
        subprocess.run([*command, "experiment", path, *args, "--trusted-local", "--output", result],
                       check=True, timeout=45)
        response = read_json(result, result=True)
        validate_message(response)
        rows = response["payload"]["steps"]
        actions = [(s["result"] or {}).get("action") for s in rows if s["protocol"] == "ipv4"]
        if name == "missing":
            if (actions != ["send", "wait", "wait"] or rows[-1]["status"] != "blocked"
                    or rows[-1]["blockedBy"] != "receive1" or rows[-1]["result"] is not None):
                raise ValueError("缺片时不应将不完整载荷送入 UDP 解码器")
        elif name == "modified":
            if (rows[-1]["differences"] != ["payload"] or rows[-1]["result"]["payload"] != "007e7d00"
                    or rows[1]["inputs"]["header"]["len"] != 32):
                raise ValueError("载荷改变后长度和差异没有沿真实输出更新")
        elif any(s["status"] != "completed" or s["differences"] != [] for s in rows):
            raise ValueError(f"组合实验与固定预期不符 {name}")
        if name == "fragments" and actions != ["send", "wait", "wait", "deliver"]:
            raise ValueError("乱序接收没有按片覆盖区间重组")
        if name in peers and {s["protocol"] for s in rows} != {peers[name]}:
            raise ValueError(f"{name} 调用了其他协议")
        if name == "ipv4-peer" and [r["inputs"]["header"]["ttl"] for r in rows] != [3, 3, 2]:
            raise ValueError("网络层未使用实际转发输出")
        if name == "ipv4-pieces" and actions != ["send", "wait", "wait", "deliver"]:
            raise ValueError("网络层乱序分片重组失败")
        checks[name] = rows
    return checks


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
                for role, specs in roles.items() if role in library["roles"].get(p, {}) for spec in specs}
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
    data["directions"] = check_directions(command, out)
    data["preheat"] = check_preheat(command, out)
    data["experiments"] = check_experiments(command, out)
    (out / "summary.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    print(f"复测 {sum(data['counts'].values())} 次，覆盖 {len(data['counts'])} 个回调，ARP 对照通过")


if __name__ == "__main__":
    main()
