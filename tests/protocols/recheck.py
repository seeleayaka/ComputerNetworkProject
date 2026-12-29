"""C's opt-in source/Windows CLI rehearsal. Only run after reviewing the local presets."""
import argparse
import csv
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]


def require(condition, description):
    if not condition:
        raise ValueError(description)


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def cases():
    for name in ("lan3", "lan3-flood", "direct", "campus", "campus-reject", "campus-repeat",
                 "mtu1500", "df", "missing", "mask16", "ttl1"):
        source = {"campus-repeat": "campus", "mtu1500": "campus", "df": "campus",
                  "missing": "campus", "mask16": "direct", "ttl1": "direct"}.get(name, name)
        yield name, source


def alter(name, project, ordinal):
    if name == "mtu1500":
        port = next(p for n in project["nodes"] if n["id"] == "R2"
                    for p in n["ports"] if p["id"] == "ppp23")
        port["mtu"] = 1500
    if name == "df":
        project["flows"][0]["df"] = True
    if name == "missing":
        project["settings"]["dropOnce"] = dict(flowId="data", ordinal=ordinal, nodeId="R2",
                                                portId="ppp23", fragmentIndex=2)
    if name == "mask16":
        next(n for n in project["nodes"] if n["id"] == "PC-A")["ports"][0]["bits"] = 16
    if name == "ttl1":
        project["flows"][0]["ttl"] = 1


def check(name, m, ordinal):
    payload = m["payload"]
    require(m["type"] == "run.completed" and payload["build"] == "protocols-v1", name)
    events = payload["events"]
    metrics = payload["metrics"]
    counts = [metrics[k] for k in ("sent", "delivered", "lost", "fragments")]
    expected = {
        "lan3": [2, 2, 0, 0], "lan3-flood": [2, 2, 0, 0], "direct": [1, 1, 0, 0],
        "campus": [30, 28, 2, 30], "campus-repeat": [30, 28, 2, 30],
        "campus-reject": [30, 18, 12, 0], "df": [30, 18, 12, 0],
        "mtu1500": [30, 28, 2, 0], "missing": [30, 27, 3, 30],
        "mask16": [1, 0, 1, 0], "ttl1": [1, 0, 1, 0],
    }
    require(counts == expected[name] and metrics["pending"] == 0, f"{name}: {counts}")
    packets = metrics["packets"]
    if name == "campus":
        ordinal = next(p["ordinal"] for p in packets if p["status"] == "delivered" and "R2" in p["path"])
        target = next(p for p in packets if p["ordinal"] == ordinal)
        split, = [e for e in events if e["traceId"] == target["traceId"] and e["kind"] == "SPLIT"]
        headers = split["data"]["headersOut"]
        require([(h["len"], h["offset"], h["mf"]) for h in headers] ==
                [(620, 0, True), (620, 75, True), (300, 150, False)], "split")
        for h in headers:
            total = sum(int(h["hex"][i:i + 4], 16) for i in range(0, 40, 4))
            while total > 65535:
                total = (total & 65535) + (total >> 16)
            require(total == 65535, "header checksum")
    if name == "missing":
        packet = next(p for p in packets if p["ordinal"] == ordinal)
        require(packet["reason"] == "reassembly_timeout" and any(
            e["traceId"] == packet["traceId"] and e["kind"] == "WIRE_DROP"
            and e["data"]["reason"] == "injected" for e in events), "missing fragment")
    if name in ("ttl1", "df"):
        code = (11, 0) if name == "ttl1" else (3, 4)
        require(any(e["kind"] == "ICMP" and e["data"]["phase"] == "received"
                    and (e["data"]["type"], e["data"]["code"]) == code for e in events), name)
    if name == "mask16":
        require(packets[0]["reason"] == "arp_timeout", name)
    if name == "campus-reject":
        require(all("R2" not in p["path"] for p in packets), name)
    if name == "mtu1500":
        require(any("R2" in p["path"] and p["status"] == "delivered" for p in packets), name)
    if name.startswith("lan3"):
        frames = {e["data"]["frameId"] for e in events if e["kind"] == "TX"
                  and e["traceId"] == packets[1]["traceId"] and e["data"]["frameHex"][24:28] == "0800"}
        seen = sum(e["kind"] == "RX" and e["nodeId"] == "C" and e["data"]["frameId"] in frames
                   for e in events)
        require(seen == int(name == "lan3-flood"), name)
    return counts, ordinal


def main():
    parser = argparse.ArgumentParser(description="复测本机已审核的五份工程和单变量对照")
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--exe", type=Path, help="已审核的 NetworkLab.exe，省略时使用组合源码")
    parser.add_argument("--out", type=Path, required=True, help="指定新目录，不覆盖旧证据")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    command = [str(args.exe.resolve())] if args.exe else [sys.executable, "-m", "netsim"]
    base = args.exe.resolve().parent if args.exe else ROOT
    summary, ordinal = [], None
    for name, source in cases():
        preset = source + ".project.json"
        project = read(base / "scenarios" / preset)
        require(project == read(ROOT / "scenarios" / preset), "场景与已审核版本不同 " + preset)
        alter(name, project, ordinal)
        path = out / (name + ".project.json")
        result = out / (name + ".json")
        save(path, project)
        subprocess.run([*command, "run", str(path), "--stack", "protocols",
                        "--trusted-local", "--output", str(result)], cwd=base, check=True, timeout=45)
        envelope = read(result)
        counts, ordinal = check(name, envelope, ordinal)
        summary.append([name, envelope["runId"], *counts])
        print(name, counts, flush=True)
    first, repeat = read(out / "campus.json"), read(out / "campus-repeat.json")
    require(first["payload"] == repeat["payload"], "标准组两次回放不同")
    with (out / "summary.csv").open("x", newline="", encoding="utf-8-sig") as f:
        table = csv.writer(f)
        table.writerow(["case", "runId", "sent", "delivered", "lost", "fragments"])
        table.writerows(summary)
    print("首尾回放相同，缺片对照序号", ordinal)


if __name__ == "__main__":
    main()
