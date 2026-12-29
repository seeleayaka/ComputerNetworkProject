"""Verify and export the installed study cases through a dedicated local server."""
import argparse
import csv
import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from netsim import study
from netsim.service import app, challenges, studies
from netsim.wire.files import read_json
from tests.core.recheck_roles import require
from tests.core.recheck_service import desktop, request
from tests.core.test_service import get, session


def post(path, body):
    data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    http = Request(app.ORIGIN + "/api/v1/" + path, data,
                   {"Origin": app.ORIGIN, "Content-Type": "application/json"})
    with build_opener(ProxyHandler({})).open(http, timeout=30) as response:
        return json.load(response)


def save(path, data):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(data, stream, ensure_ascii=False, separators=(",", ":"))
        stream.write("\n")


def verify_case(ws, out, key, project, preset, *, fault=False):
    body = dict(project=project, study=preset)
    directory = out / key
    directory.mkdir()
    rows = post("study/plan", body)["rows"]
    require(rows == study.plan(body)["rows"], f"{key} 计划与源码不一致")
    save(directory / f"{key}.project.json", project)
    save(directory / f"{key}.study.json", preset)
    results = []
    for row in rows:
        index = row["index"]
        run_id = f"{key}-{index + 1}"
        result = request(ws, run_id, project=row["project"])
        message = app.message("run.completed", run_id, **result)
        params = dict(body, index=index, message=message)
        reviewed = post("study/evaluate", params)
        require(reviewed == study.evaluate(params), f"{run_id} 判据与源码不一致")
        require(reviewed["runId"] == run_id and reviewed["value"] == row["value"], "回放串组")
        for item in reviewed["results"]:
            if item["seq"] is not None:
                event = result["events"][item["seq"] - 1]
                require(event["seq"] == item["seq"] and event["tMs"] == item["tMs"], "错误的事件序号")
        if len(rows) > 1 and index == 0:
            # A real replay from a different group must be refused even if its
            # deliver/loss counts and observation window happen to be identical.
            try:
                post("study/evaluate", dict(params, index=1))
            except HTTPError as e:
                require(e.code == 422 and json.load(e)["detail"]["path"] == "/message/payload/inputDigest",
                        "错误的错组诊断")
            else:
                raise ValueError("错误组号没有被拒绝")
        save(directory / f"{run_id}.replay.json", dict(
            format="python-lab-replay", version=1, project=row["project"], message=message,
        ))
        results.append(dict(reviewed, endMs=result["endMs"], events=len(result["events"]),
                            warnings=result["warnings"]))
    statuses = {r["status"] for r in results}
    require("fail" in statuses if fault else statuses == {"pass"}, f"{key} 的预期状态不符")
    save(directory / "results.json", results)
    print(key, [(r["value"], r["status"]) for r in results], flush=True)
    return results


def verify(root, out):
    enrolled = {key: (filename, preset) for key, filename, preset in studies.presets(root)}
    expected = {"direct", "campus-mtu", "roles-rip", "roles-dns"}
    require(set(enrolled) == expected, "本轮需要四套已审阅方案")
    available = get("/api/v1/studies")
    require({row["id"] for row in available} == expected, "打包后缺少实验方案")
    catalog = get("/api/v1/challenges")
    require(catalog == [card for card, _ in challenges.presets(root)], "挑战列表不匹配")
    require({item["id"] for item in catalog} == {"dns-reply", "subnet-mask", "second-mtu"}, "缺少内置挑战")
    reports = {}
    with session() as ws:
        for item in available:
            key = item["id"]
            filename, preset = enrolled[key]
            project = get("/api/v1/scenarios/" + filename)
            require(project == read_json(root / filename), "配套工程与审核版本不一致")
            require(item["scenario"] == filename and get("/api/v1/studies/" + key) == preset, "内置方案不符")
            reports[key] = verify_case(ws, out, key, project, preset)
        for summary in catalog:
            key = summary["id"]
            case = get("/api/v1/challenges/" + key)
            require(case == challenges.load(root, key), "故障与审核版本不一致")
            path = "challenges/" + key + "/check"
            broken = post(path, dict(project=case["project"]))
            require(broken["eligible"] and not broken["repaired"], f"{key} 初始故障未被识别")
            filename, preset = enrolled[case["studyId"]]
            correct = post(path, dict(project=read_json(root / filename)))
            require(correct["eligible"] and correct["repaired"], f"{key} 修复检查错误")
            require(correct["study"] == broken["study"] == preset, "挑战判据被替换")
            reports[key] = verify_case(ws, out, key, case["project"], preset, fault=True)
        # Negative controls for misleading zeros. The same UDP delivery has
        # no observable built-in receive decision until capture is enabled.
        direct = read_json(root / "direct.project.json")
        usage = read_json(root / "roles-dns.project.json")
        for i, (project, rule, status) in enumerate((
            (direct, dict(metric="udpAccepted", nodeId="PC-B", flowId="data", op="==", expected=0), "missing"),
            (dict(direct, settings=dict(direct["settings"], captureInputs=True, captureBuiltins=True)),
             dict(metric="udpAccepted", nodeId="PC-B", flowId="data", op="==", expected=1), "pass"),
            (usage, dict(metric="dnsReturned", nodeId="H2", op="==", expected=0), "missing"),
        )):
            run_id = f"capture-check-{i}"
            result = request(ws, run_id, project=project)
            message = app.message("run.completed", run_id, **result)
            spec = dict(format="python-lab-study", version=1, name="采集范围", sweep=None, rules=[rule])
            grade = post("study/evaluate", dict(project=project, study=spec, index=0, message=message))
            require(grade["status"] == status, "未采集或非请求方被错误计数")
    ops = {"==": "等于", "!=": "不等于", ">": "大于", "<": "小于", ">=": "至少", "<=": "至多", "observe": "仅观察"}
    statuses = {"pass": "通过", "fail": "未通过", "observed": "已观察", "missing": "无样本"}
    with (out / "逐组判定.csv").open("x", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["方案或故障", "组号", "取值", "指标", "单位", "条件", "期望", "实测", "判定", "代表事件", "时刻 (ms)", "运行号"])
        for name, groups in reports.items():
            for row in groups:
                for item in row["results"]:
                    writer.writerow([name, row["index"] + 1, row["value"], item["label"], item["unit"],
                                     ops[item["op"]], item["expected"], item["actual"], statuses[item["status"]],
                                     item["seq"], item["tMs"], row["runId"]])
    print(f"已核验 {len(reports)} 套配置的 {sum(map(len, reports.values()))} 组回放和 3 组采集范围反例")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True, type=Path)
    parser.add_argument("--trusted-local", required=True, action="store_true")
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    if not 49152 <= args.port <= 65535:
        parser.error("需要独立的本机端口 49152 至 65535")
    root = args.run.resolve()
    exe = root / "unpacked/NetworkLab-Integration/可直接运行程序/NetworkLab.exe"
    args.out.mkdir(parents=True)
    with desktop(exe, root, args.port):
        verify(root / "src/scenarios", args.out)


if __name__ == "__main__":
    main()
