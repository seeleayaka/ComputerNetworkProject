"""Opt-in cross-stack checks for protocol programs, physical inputs and replay."""
import argparse
import csv
import json
from pathlib import Path
import subprocess
import sys

from netsim.report import report
from netsim.wire.files import read_json

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / "contracts/v1/protocols"


def require(condition, description):
    if not condition:
        raise ValueError(description)


def migrate(project):
    """Move an existing scenario's common bridge and RIP policies to global roles."""
    lib = project["protocols"]
    for program in project.pop("programs"):
        program["protocol"] = program.pop("slot")
        lib["programs"].append(program)
    for node in project["nodes"]:
        for slot, key in node.pop("bindings", {}).items():
            role = {"bridge": "forward", "rip": "receive"}[slot]
            selected = lib["roles"].setdefault(slot, {}).setdefault(role, key)
            require(selected == key, "此对照仅迁移所有参与者使用相同程序的实验")


def scenarios():
    for name in ("two-host", "quiet", "lan3", "direct", "slower", "delay", "mtu620", "global"):
        base = {"quiet": "two-host", "global": "campus", "slower": "direct",
                "delay": "direct", "mtu620": "direct"}.get(name, name)
        folder = SAMPLES if base == "two-host" else ROOT / "scenarios"
        project = read_json(folder / (base + ".project.json"))
        library = "quiet" if name == "quiet" else "arp"
        project["protocols"] = read_json(SAMPLES / (library + ".library.json"))
        if name == "global":
            migrate(project)
        if name in ("slower", "delay"):
            edge = next(link for link in project["links"] if link["id"] == "PC-A-S1")
            edge.update({"rateKbps": 100} if name == "slower" else {"delayMs": 80})
        if name == "mtu620":
            port = next(p for n in project["nodes"] if n["id"] == "R1"
                        for p in n["ports"] if p["id"] == "lan2")
            port["mtu"] = 620
        yield name, project


def check(name, project, envelope):
    summary = report(envelope, project=project)
    metrics = summary["metrics"]
    events = envelope["payload"]["events"]
    require(summary["build"] == "protocols-v1", "必须使用已审核的正式协议栈")
    decisions = [e for e in events if e["kind"] == "PROTOCOL"]
    switches = {n["id"] for n in project["nodes"] if n["type"] == "switch"}
    require(not any(e["nodeId"] in switches for e in decisions), "中继交换机误处理 ARP")
    if name == "quiet":
        require(len(decisions) == 2 and decisions[-1]["data"]["action"] == "ignore"
                and summary["losses"][0]["cause"]["tMs"] == 1500
                and sum(e["kind"] == "TX" for e in events) == 1, "静默应答或超时不符")
    elif name == "two-host":
        require([e["data"]["action"] for e in decisions] == ["request", "reply", "accept"]
                and metrics["packets"][0]["doneMs"] == 154, "直连握手或到达时间不符")
    elif name == "global":
        require(all("bindings" not in node for node in project["nodes"]), "存在残留的设备绑定")
        require((metrics["delivered"], metrics["lost"], metrics["fragments"]) == (28, 2, 30),
                "全局协议角色未保持校园网基线")
    elif name != "lan3":
        roles = {e["data"]["role"] for e in decisions if e["nodeId"] == "R1"}
        require(roles == {"initiator", "responder"}, "网关应随交互承担两种角色")
        elapsed = metrics["packets"][0]["doneMs"] - metrics["packets"][0]["sentMs"]
        require(elapsed == {"direct": 660, "slower": 779, "delay": 750, "mtu620": 655}[name],
                f"{name} 交付耗时错误 {elapsed}")
        if name == "mtu620":
            require(metrics["fragments"] == 3 and len(summary["reassembled"]) == 1, "分片联动不符")
    if name != "global":
        expected = {"lan3": 2, "quiet": 0}.get(name, 1)
        require(metrics["delivered"] == expected and decisions, f"{name} 角色或交付数不符")
    return [metrics[k] for k in ("sent", "delivered", "lost", "fragments")]


def main():
    parser = argparse.ArgumentParser(description="已审核的 A+C 协议库跨拓扑实测")
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--exe", type=Path)
    parser.add_argument("--device-roles", action="store_true", help="检查本机选择、控制流和五层联动")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True)
    command = [str(args.exe.resolve())] if args.exe else [sys.executable, "-m", "netsim"]
    cwd = args.exe.resolve().parent if args.exe else ROOT
    if args.exe:
        for path in SAMPLES.glob("*.json"):
            require(read_json(cwd / "examples/protocols" / path.name) == read_json(path),
                    f"联调包内的协议样例与源码不符 {path.name}")
    if args.device_roles:
        from .device_cases import scenarios as cases, check as verify
    else:
        cases, verify = scenarios, check
    rows = []
    for name, project in cases():
        file = out / f"{name}.project.json"
        result = out / f"{name}.json"
        file.write_text(json.dumps(project, ensure_ascii=False, indent=2) + "\n", "utf-8")
        subprocess.run([*command, "run", file, "--stack", "protocols", "--trusted-local", "--output", result],
                       cwd=cwd, check=True, timeout=45)
        envelope = read_json(result, result=True)
        counts = verify(name, project, envelope)
        rows.append([name, envelope["runId"], *counts])
        print(name, counts, flush=True)
    with (out / "summary.csv").open("x", encoding="utf-8-sig", newline="") as f:
        table = csv.writer(f)
        table.writerow(["case", "runId", "sent", "delivered", "lost", "fragments"])
        table.writerows(rows)


if __name__ == "__main__":
    main()
