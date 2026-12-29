"""Opt-in A+C capacity and fault checks. Use only with reviewed local programs."""
import argparse
from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import sys

from netsim.report import report
from netsim.wire import validate_message
from netsim.wire.files import read_json
from tests.core.recheck_roles import require

ROOT = Path(__file__).resolve().parents[2]


def capacity(library, *, extra_cable=False):
    """Eight LANs. Remove four opposite pairs from the complete PPP mesh."""
    nodes, links, flows = {}, [], []

    def node(key, kind, x, y):
        nodes[key] = dict(id=key, type=kind, x=x, y=y, ports=[])

    def connect(a, b, medium="ethernet"):
        def port(key):
            ports = nodes[key]["ports"]
            name = f"p{len(ports)}"
            ports.append(dict(id=name, medium=medium, mtu=1500,
                              mac=None, ip=None, bits=None, gateway=None))
            return dict(nodeId=key, portId=name)
        links.append(dict(id=f"L{len(links) + 1}", a=port(a), b=port(b),
                          rateKbps=100_000, delayMs=3, up=True))

    for i in range(8):
        x, side = 160 + (i % 4) * 280, 1 if i < 4 else -1
        node(f"R{i}", "router", x, 420 - 90 * side)
        node(f"S{i}", "switch", x, 420 - 210 * side)
        connect(f"R{i}", f"S{i}")
        for suffix, dx in (("a", -60), ("b", 60)):
            node(f"H{i}{suffix}", "host", x + dx, 420 - 330 * side)
            connect(f"S{i}", f"H{i}{suffix}")
        # The two ends have no direct PPP cable. Each delivery needs RIP.
        flows.append(dict(id=f"F{i}", source=f"H{i}a", target=f"H{(i + 4) % 8}b",
                          startMs=100, intervalMs=40, count=8 if i < 4 else 7,
                          ipBytes=1500, ttl=64, df=False))
    for i in range(8):
        for j in range(i + 1, 8):
            if j - i != 4:
                connect(f"R{i}", f"R{j}", "ppp")
    if extra_cable:
        connect("R0", "R4", "ppp")
    return dict(format="python-lab", version=1, nodes=list(nodes.values()), links=links,
                flows=flows, actions=[], protocols=library,
                settings=dict(periodMs=4000, coldArp=True, warmupMs=5000))


def _line(library, switches, *, first_rate=100_000, capture=False):
    """Isolate one limit without competing with a full mesh of periodic RIP updates."""
    nodes, links = [], []
    for i in range(switches + 2):
        host = i in (0, switches + 1)
        ports = [dict(id=f"p{j}", medium="ethernet", mtu=1500,
                      mac=None, ip=None, bits=None, gateway=None) for j in range(1 if host else 2)]
        row, col = divmod(i, 8)
        current = dict(id=f"H{i}" if host else f"S{i}", type="host" if host else "switch",
                       x=100 + 140 * (7 - col if row % 2 else col), y=100 + 130 * row, ports=ports)
        if nodes:
            prev = nodes[-1]
            links.append(dict(id=f"L{i}", a=dict(nodeId=prev["id"], portId=prev["ports"][-1]["id"]),
                              b=dict(nodeId=current["id"], portId="p0"), delayMs=1, up=True,
                              rateKbps=first_rate if i == 1 else 100_000))
        nodes.append(current)
    flow = dict(id="F0", source=nodes[0]["id"], target=nodes[-1]["id"], startMs=100,
                intervalMs=40, count=60, ipBytes=1500, ttl=64, df=False)
    return dict(format="python-lab", version=1, nodes=nodes, links=links, flows=[flow],
                actions=[], protocols=library,
                settings=dict(periodMs=4000, coldArp=False, warmupMs=5000, captureInputs=capture))


def cases(base, *, mixed=False):
    yield "capacity", base, None
    for name, rate, cut in (("in-flight", 100_000, 143), ("queue", 100, 225)):
        p = deepcopy(base)
        p["links"][1]["rateKbps"] = rate
        p["actions"] = [dict(linkId="L2", tMs=cut, up=False),
                        dict(linkId="L2", tMs=cut + 1, up=True)]
        yield name, p, None

    p = deepcopy(base)
    p["nodes"].append(dict(p["nodes"][-1], id="H8"))
    yield "node-33", p, "/nodes"
    yield "link-49", capacity(base["protocols"], extra_cable=True), "/links"
    p = deepcopy(base)
    p["flows"][0]["count"] += 1
    yield "packet-61", p, "/flows"
    p = deepcopy(base)
    p["flows"][-1]["startMs"] = 90_001 - 6 * 40
    yield "late", p, "/flows/7"
    yield "replay-size", _line(base["protocols"], 28, capture=True), "大小"
    yield "time-horizon", _line(base["protocols"], 1, first_rate=1), "虚拟时间"
    if mixed:
        # Keep the original stress cases separately. A wall timeout is still a failure.
        p = deepcopy(base)
        p["settings"]["periodMs"] = 1000
        for flow in p["flows"]:
            flow["intervalMs"] = 12800
        yield "mixed-size", p, "大小"
        p = deepcopy(base)
        p["links"][1]["rateKbps"] = 1
        p["settings"]["coldArp"] = False
        p["flows"] = [dict(p["flows"][0], count=60)]
        yield "mixed-horizon", p, "虚拟时间"
    yield "recovery", base, None


def verify(name, project, envelope):
    summary = report(envelope, project=project)
    events = envelope["payload"]["events"]
    frames = [e["data"] for e in events if e["kind"] == "TX"]
    links = {frame["linkId"] for frame in frames}
    require(len(links) == len(project["links"]) == 48, "存在未实际发送的链路")
    require(len(project["nodes"]) == 32 and summary["build"] == "protocols-v1", "设备数量或协议栈不符")
    metrics = summary["metrics"]
    # At 100 kbps a 1518 B frame occupies 122 ms. From t=126, the
    # three queued departures are 248, 370 and 492. Propagation adds 3 ms.
    flight, waiting = "link_changed_in_flight", "link_changed_in_queue"
    expected = {"in-flight": [(144, flight)],
                "queue": [(248, waiting), (251, flight), (370, waiting), (492, waiting)]}
    drops = [(e["tMs"], e["data"]["reason"]) for e in events if e["kind"] == "WIRE_DROP"]
    require(drops == expected.get(name, []), f"{name} 断线时序或丢帧原因不符")
    lost = [(p["flowId"], p["ordinal"], p["reason"]) for p in metrics["packets"] if p["status"] == "lost"]
    failures = {"in-flight": [("F0", 2, flight)],
                "queue": [("F0", 1, flight)] + [("F0", i, waiting) for i in (2, 3, 4)]}
    require(lost == failures.get(name, []) and metrics["sent"] == 60
            and metrics["delivered"] == 60 - len(lost), f"{name} 逐原报结果不符")
    flows = {f["id"]: f for f in project["flows"]}
    for packet in metrics["packets"]:
        if packet["status"] == "delivered":
            flow, path = flows[packet["flowId"]], packet["path"]
            require(len(path) == 7 and (path[0], path[-1]) == (flow["source"], flow["target"])
                    and len(set(path)) == 7, f"{name} 实际路径未通过两段 PPP")
    return dict(sent=60, delivered=metrics["delivered"], events=len(events), links=len(links),
                tx=len(frames), maxQueuedMs=max(f["queuedMs"] for f in frames), drops=drops)


def execute(command, cwd, source, target, expected, env=None):
    proc = subprocess.run([*command, "run", source, "--stack", "protocols", "--trusted-local",
                           "--output", target], cwd=cwd, capture_output=True, env=env, timeout=45)
    if expected is not None:
        require(proc.returncode == 1 and not target.exists(), f"{source.name} 超限输入未正确终止")
        msg = json.loads(proc.stderr)
        validate_message(msg)
        error = msg["payload"]
        target.with_suffix(".error.json").write_bytes(proc.stderr)
        require(msg["type"] == "run.error" and error["code"] == "LIMIT"
                and (error["path"] == expected if expected.startswith("/") else expected in error["message"]),
                f"{source.name} 预期资源上限 {expected}，实际为 {error}")
        return error
    proc.check_returncode()
    return read_json(target, result=True)


def portable_env():
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PYTHON")
           and k.upper() != "VIRTUAL_ENV"}
    if os.name == "nt":
        env["PATH"] = os.pathsep.join([str(Path(env["SYSTEMROOT"]) / "System32"), env["SYSTEMROOT"]])
    return env


def main():
    parser = argparse.ArgumentParser(description="校验满配拓扑、断线、超限及失败后重跑")
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--exe", type=Path)
    parser.add_argument("--mixed", action="store_true", help="额外检查满配路由更新与超限同时发生的两组高负载场景")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True)
    library = read_json(ROOT / "scenarios/standard.library.json")
    require(sum(map(len, library["roles"].values())) == 16, "需要完整的 16 个标准角色")
    if args.exe:
        exe = args.exe.resolve()
        require(read_json(exe.parent / "scenarios/standard.library.json") == library, "解压版标准库不一致")
        env = portable_env()
    rows = {}
    for name, project, expected in cases(capacity(library), mixed=args.mixed):
        source = out / f"{name}.project.json"
        source.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        result = execute([sys.executable, "-m", "netsim"], ROOT, source, out / f"{name}.json", expected)
        if expected is None:
            row = verify(name, project, result)
            if name == "recovery":
                baseline = read_json(out / "capacity.json", result=True)
                require(baseline["payload"] == result["payload"], "异常后重跑与首轮不一致")
        else:
            row = {k: result[k] for k in ("code", "path", "message")}
        if args.exe:
            portable = execute([exe], out, source, out / f"{name}.exe.json", expected, env)
            require((result == portable if expected else result["payload"] == portable["payload"]),
                    f"{name} 解压版与源码结果不同")
        rows[name] = row
        print(name, row, flush=True)
    (out / "summary.json").write_text(json.dumps(dict(comparedExe=bool(args.exe), cases=rows),
                                                 ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
