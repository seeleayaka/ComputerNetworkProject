"""Export the web guide's numbered samples from a verified run without executing user code."""
import argparse
import csv
from io import StringIO
import json
from pathlib import Path

from netsim.report import packet_csv, report
from netsim.wire import validate_experiment, validate_message
from netsim.wire.files import read_json
from tests.core.recheck_roles import require

# Keep the numbers in sync with web-guide.md. Do not infer the order from filenames.
NETWORKS = (
    ("devices", "five-layers", "01-五层联动"),
    ("devices", "five-fragmented", "02-双向分片"),
    ("devices", "udp-versions", "03-不同接收版本"),
    ("devices", "udp-one-off", "04-仅关闭B接收"),
    ("devices", "udp-flood", "05-旁听副本"),
    ("devices", "rip-idle", "06-无业务RIP"),
    ("devices", "rip-outage", "07-链路中断与恢复"),
    ("devices", "rip-preheat", "08-预热排队"),
    ("devices", "line-native", "09-内置线路"),
    ("devices", "line-pair", "10-曼彻斯特双方"),
    ("devices", "line-off", "11-单端关闭"),
    ("devices", "line-mismatch", "12-码型不匹配"),
    ("devices", "dns-native", "13-DNS正常"),
    ("devices", "dns-off", "14-DNS应答端关闭"),
    ("devices", "dns-lost-reply", "15-回程缺片"),
    ("devices", "dns-client-ignore", "16-客户端忽略"),
    ("results", "campus", "17-校园网基线"),
    ("results", "mtu1500", "18-出口MTU1500"),
    ("results", "df", "19-禁止分片DF"),
    ("results", "missing", "20-丢失第二片"),
)
PEERS = ("line-peer", "ethernet-peer", "ppp-peer", "ipv4-peer", "ipv4-pieces", "udp-peer", "dns-peer")


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def paired(run, group, filename):
    source = read_json(run / f"source-{group}" / filename, result=True)
    portable = read_json(run / f"exe-{group}" / filename, result=True)
    # A new process assigns a different runId. All simulation output must agree.
    for item in (source, portable):
        validate_message(item)
    require(source["type"] == portable["type"] and source["payload"] == portable["payload"],
            f"{filename} 的源码与解压版结果不同")
    return source


def materials(run):
    manifest = read_json(run / "manifest.json")
    require(manifest["status"] == manifest.get("recordingsStatus") == "verified"
            and manifest.get("studioReplay", {}).get("status") == "verified",
            "需要完成源码、解压版和工作台回放核验的装配目录")
    files = {}
    table = StringIO(newline="")
    index = csv.writer(table)
    index.writerow(["文件名前缀", "事件数", "发送原报数", "交付数", "丢失数", "生成的分片数"])
    for group, key, name in NETWORKS:
        project = read_json(run / f"source-{group}/{key}.project.json")
        require(project == read_json(run / f"exe-{group}/{key}.project.json"), f"{key} 的两份工程不同")
        message = paired(run, group, key + ".json")
        summary = report(message, project=project)
        metrics = summary["metrics"]
        require(not metrics["pending"], f"{key} 仍有未完成的原报")
        index.writerow([name, len(message["payload"]["events"]), metrics["sent"], metrics["delivered"],
                        metrics["lost"], metrics["fragments"]])
        bundle = dict(format="python-lab-replay", version=1, project=project, message=message)
        files[f"整网回放/{name}.replay.json"] = encode(bundle)
        files[f"逐包记录/{name}.packets.csv"] = packet_csv(summary).decode("utf-8-sig").encode("utf-8-sig")

    library = read_json(run / "src/scenarios/standard.library.json")
    for key in PEERS:
        name = f"{key}.experiment.json"
        experiment = read_json(run / "source-layers" / name)
        require(experiment == read_json(run / "exe-layers" / name)
                == read_json(run / "src/contracts/v1/experiments" / name), f"{key} 不是本轮原始模板")
        if not experiment["protocols"]["programs"]:
            experiment["protocols"] = library
        validate_experiment(experiment)
        rows = paired(run, "layers", f"{key}.steps.json")["payload"]["steps"]
        require(len(rows) == len(experiment["steps"]) and len({r["protocol"] for r in rows}) == 1
                and all(r["status"] == "completed" and not r["differences"] for r in rows),
                f"{key} 的同层步骤或预期不符")
        files[f"同层实验/{name}"] = encode(experiment)

    files["实验数据索引.csv"] = table.getvalue().encode("utf-8-sig")
    return files


def main():
    cli = argparse.ArgumentParser(description="根据核验过的装配目录生成网页手册的 408 实验附件")
    cli.add_argument("--run", required=True, type=Path)
    cli.add_argument("--out", required=True, type=Path, help="新的输出目录，不覆盖已有内容")
    args = cli.parse_args()
    files = materials(args.run)
    args.out.mkdir(parents=True)
    for name, content in files.items():
        target = args.out / name
        target.parent.mkdir(exist_ok=True)
        with target.open("xb") as stream:
            stream.write(content)
    print(f"{len(NETWORKS)} 份整网回放与逐包 CSV，{len(PEERS)} 份同层实验和一份索引已写入 {args.out}")


if __name__ == "__main__":
    main()
