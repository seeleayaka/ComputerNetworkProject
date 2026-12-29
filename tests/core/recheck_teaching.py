"""Rebuild the classroom files from a verified integration and a reviewed empty-canvas run."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys

from netsim.extract import extract
from netsim.report import packet_csv, report
from netsim.wire import validate_experiment, validate_message, validate_project
from netsim.wire.files import read_json
from tests.core.recheck_limits import portable_env
from tests.core.recheck_roles import require

EXAMPLES = Path(__file__).resolve().parents[2] / "contracts/v1/experiments"
BLANK = {
    "05-空白建网-出口700": "campus-700",
    "06-空白建网-出口1500": "campus-1500",
    "07-空白建网-共享出口1000": "shared-1000",
    "08-空白建网-共享出口100": "shared-100",
}
QUIET = dict(id="arp-reply-lab-v2", protocol="arp", name="目的主机静默", revision=2, source='''class Program:
    def on_request(self, local_ip, sender_ip, sender_mac, now_ms):
        if local_ip == "192.168.20.10":
            return {"action": "ignore", "reason": "本轮只让目的主机静默"}
        return {"action": "reply", "reason": "为本地地址应答"}
''')


def projects(work, blank, library):
    campus = read_json(work / "source-results/programmable.project.json")
    require(campus["protocols"] == library, "校园网应使用本轮标准库")
    campus["protocols"]["programs"].append(QUIET)
    yield "01-正常应答", deepcopy(campus)
    campus["protocols"]["roles"]["arp"]["responder"] = QUIET["id"]
    yield "02-仅目的主机静默", campus

    pair = read_json(work / "source-roles/two-host.project.json")
    pair["links"][0].update(rateKbps=128, delayMs=2)
    pair["flows"][0].update(count=8, ipBytes=1500, intervalMs=150)
    yield "03-低负载", deepcopy(pair)
    pair["flows"][0]["intervalMs"] = 30
    yield "04-高负载", pair

    for label, filename in BLANK.items():
        data = read_json(blank / f"{filename}.replay.json", result=True)
        require(data["project"]["protocols"] == library, f"{filename} 的标准库与本轮不符")
        yield label, data["project"]

    three = read_json(EXAMPLES / "services.project.json")
    three["protocols"] = library
    three["settings"]["captureInputs"] = True
    yield "09-同网三流-一端静默", deepcopy(three)
    next(f for f in three["flows"] if f["id"] == "quiet")["traffic"]["reply"] = True
    yield "10-同网三流-均应答", three

    for label, name in [("11-混合业务-协议输入复测", "traffic"), ("12-双向分片-完整", "both-None"),
                        ("13-双向分片-去程缺片", "both-R2"), ("14-双向分片-回程缺片", "both-R3")]:
        project = read_json(work / f"source-layers/{name}.project.json")
        project["settings"]["captureInputs"] = True
        yield label, project

    routes = read_json(EXAMPLES / "three-prefix.project.json")
    weighted, = routes["protocols"]["programs"]
    routes["protocols"] = deepcopy(library)
    routes["protocols"]["programs"].append(weighted)
    yield "15-三前缀-标准度量", deepcopy(routes)
    routes["protocols"]["roles"]["rip"]["receive"] = weighted["id"]
    yield "16-三前缀-自选度量", routes


def experiments(work, library, recorded):
    for name, label in [("arp", "01-ARP-查询与跳过"), ("ethernet", "02-UDP-IPv4-以太网"),
                        ("ppp", "03-UDP-IPv4-PPP"), ("fragments", "04-乱序重组-312"),
                        ("missing", "05-缺片阻塞-31"), ("modified", "06-载荷长度对照")]:
        plan = read_json(work / f"source-layers/{name}.experiment.json")
        if not plan.get("protocols", {}).get("programs"):
            plan["protocols"] = library
        yield label, plan
    for key, label in [("11", "07-整网提取-ARP查询"), ("16", "08-整网提取-RIP安装")]:
        record = read_json(recorded[key], result=True)
        events = record["message"]["payload"]["events"]
        for call in extract(record):
            if key == "11" and call["callback"] == "on_resolve":
                break
            if key == "16" and call["callback"] == "on_entry":
                row = events[call["seq"] - 1]["data"]["entries"][call["entry"]]
                if row["decisionMetric"] == 15:
                    break
        else:
            raise ValueError(f"找不到 {label} 的原始调用")
        yield label, extract(record, seq=call["seq"], entry=call.get("entry"), part="experiment")


def save(path, data):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(data, stream, ensure_ascii=False, separators=(",", ":"))
        stream.write("\n")


def check_observation(key, result, stats):
    """Catch shared regressions that identical source and EXE output cannot reveal."""
    packets = stats["metrics"]["packets"]
    if key in {"01", "02"}:
        losses = {p["flowId"]: p["reason"] for p in packets if p["status"] == "lost"}
        expected = {"ttl": "ttl_expired", "df": "df_mtu"}
        if key == "02":
            expected.update(dict.fromkeys(("normal", "split", "restored"), "arp_timeout"))
        require(losses == expected and len(packets) == 5, f"{key} 应答对照不符")
    elif key in {"03", "04"}:
        delays = [p["doneMs"] - p["sentMs"] for p in packets if p["status"] == "delivered"]
        require(len(delays) == 8 and sum(delays) == (788 if key == "03" else 2692), f"{key} 排队时延不符")
    elif key in {"09", "10"}:
        echoes = {e["flowId"]: (e["phase"], e["rttMs"]) for e in stats["echoes"]}
        expected = ("ignored", None) if key == "09" else ("returned", 102)
        require(stats["metrics"]["delivered"] == 3 and echoes.get("quiet") == expected,
                f"{key} 交付或应答状态不符")
    elif key in {"15", "16"}:
        prefix = [f"172.20.{i}.0/24" for i in (20, 21, 22)]
        metrics = [2, 2, 2] if key == "15" else [15, 9, 6]
        routes = [(e["data"]["prefix"], e["data"]["after"]["metric"]) for e in result["payload"]["events"]
                  if e["kind"] == "ROUTE" and e["nodeId"] == "West" and e["data"]["prefix"] in prefix]
        require(routes[:3] == list(zip(prefix, metrics)) and stats["metrics"]["delivered"] == 3,
                f"{key} 路由度量或交付数不符")


def rebuild(work, blank, out):
    manifest = read_json(work / "manifest.json")
    require(manifest["status"] == "verified" and manifest.get("recordingsStatus") == "verified",
            "请先核对 Windows 解压版与源码")
    src = work / "src"
    exe = work / "unpacked/NetworkLab-Integration/可直接运行程序/NetworkLab.exe"
    library = read_json(src / "scenarios/standard.library.json")
    require(read_json(exe.parent / "scenarios/standard.library.json") == library, "标准库版本不同")
    arp = read_json(src / "contracts/v1/protocols/arp.library.json")
    rip = read_json(EXAMPLES / "three-prefix.project.json")["protocols"]
    allowed = [*library["programs"], *arp["programs"], *rip["programs"], QUIET]
    out.mkdir(parents=True)
    folder, source, portable = out / "分层与整网实验", out / "source", out / "exe"
    plans = folder / "组合实验"
    plans.mkdir(parents=True)
    source.mkdir()
    portable.mkdir()

    def compare(key, data, *command):
        require(not data.get("programs") and all(p in allowed for p in data["protocols"]["programs"]),
                f"{key} 含未审核程序")
        results = []
        for path, cmd, cwd, env in [(source, [sys.executable, "-m", "netsim"], src, None),
                                    (portable, [exe], portable, portable_env())]:
            target = path / f"{key}.json"
            subprocess.run([*cmd, *command, "--trusted-local", "--output", target],
                           cwd=cwd, env=env, check=True, timeout=60)
            result = read_json(target, result=True)
            validate_message(result)
            results.append(result)
        require(results[0]["payload"] == results[1]["payload"], f"{key} 源码和解压版结果不同")
        return results[0]

    recorded, checks = {}, {}
    for name, data in projects(work, blank, library):
        key = name[:2]
        validate_project(data)
        project = source / f"{key}.project.json"
        save(project, data)
        result = compare(key, data, "run", project, "--stack", "protocols")
        stats = report(result, project=data)
        check_observation(key, result, stats)
        csv = b"\xef\xbb\xbf" + packet_csv(stats)
        if name in BLANK:
            base = blank / BLANK[name]
            browser = read_json(base.with_suffix(".replay.json"), result=True)
            require(browser["message"]["payload"] == result["payload"], f"{name} 页面事件不同")
            require(base.with_suffix(".packets.csv").read_bytes() == csv, f"{name} 页面 CSV 不同")
        if key == "11":
            require(result["payload"] == read_json(work / "source-layers/traffic.json", result=True)["payload"],
                    "独立复测引用了另一份混合业务")
        recorded[key] = folder / f"{name}.replay.json"
        save(recorded[key], dict(format="python-lab-replay", version=1, project=data, message=result))
        (folder / f"{name}.packets.csv").write_bytes(csv)
        checks[name] = dict(events=len(result["payload"]["events"]),
                            counts=[stats["metrics"][k] for k in ("sent", "delivered", "lost", "fragments")])
        print(name, checks[name], flush=True)

    for name, plan in experiments(work, library, recorded):
        validate_experiment(plan)
        path = plans / f"{name}.experiment.json"
        save(path, plan)
        rows = compare("exp" + name[:2], plan, "experiment", path)["payload"]["steps"]
        require(len(rows) == len(plan["steps"]), f"{name} 结果步数不符")
        for i, row in enumerate(rows, 1):
            expected = ("completed", [])
            if i == len(rows) and name.startswith("05"):
                expected = ("blocked", None)
            if i == len(rows) and name.startswith("06"):
                expected = ("completed", ["payload"])
            require((row["status"], row["differences"]) == expected, f"{name} 第 {i} 步不符")
        checks[name] = dict(steps=len(rows), last=expected)
        print(name, checks[name], flush=True)
    require(len(recorded) == 16 and len(checks) == 24, "样例数量不全")
    save(out / "summary.json", dict(versions=manifest["versions"], checks=checks))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--blank", type=Path, required=True, help="本轮浏览器从空白搭网导出的目录")
    parser.add_argument("--out", type=Path, required=True, help="全新的输出目录")
    parser.add_argument("--trusted-local", action="store_true", required=True)
    args = parser.parse_args()
    rebuild(args.run.resolve(), args.blank.resolve(), args.out.resolve())
