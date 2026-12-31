"""Opt-in Windows package check against reviewed, previously verified recordings."""
import argparse
from contextlib import contextmanager
from copy import deepcopy
import json
import os
from pathlib import Path
import socket
import subprocess
from time import monotonic, sleep
from unittest.mock import patch
from urllib.request import ProxyHandler, Request, build_opener

from netsim.integration import _results
from netsim.service import app
from netsim.wire import LIMITS
from netsim.wire.files import read_json
from tests.core.recheck_limits import portable_env
from tests.core.recheck_roles import require
from tests.core.test_service import get, protocol_test, read, session


@contextmanager
def desktop(exe, work, port=None):
    listener = app.server_options(port=port)
    authority = f"{listener['host']}:{listener['port']}"
    # Only the test client follows this temporary listener. Never attach to the
    # user's default workbench if another instance already owns its port.
    with socket.socket() as probe:
        probe.bind((listener["host"], listener["port"]))
    command = [exe]
    if port is not None:
        command.extend(["serve", "--stack", "protocols", "--trusted-local", "--port", str(port)])
    with (patch.multiple(app, AUTHORITY=authority, ORIGIN="http://" + authority),
          subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, cwd=work,
                           env=portable_env(), creationflags=subprocess.CREATE_NO_WINDOW) as server):
        try:
            if port is None:
                server.stdin.write(b"Y\n")
                server.stdin.flush()
            deadline = monotonic() + 15
            while True:
                require(server.poll() is None and monotonic() < deadline, "集成包未能启动")
                try:
                    health = get("/api/v1/health")
                    break
                except OSError:
                    sleep(0.1)
            require(server.poll() is None and health == dict(v=1, status="ready", build="protocols-v1"),
                    "未启动预期的本机协议服务")
            yield
        finally:
            if server.poll() is None:
                server.terminate()
            server.wait(timeout=10)


def expect(ws, key, tag):
    response = read(ws, timeout=30)
    require(response["runId"] == key and response["type"] == tag,
            f"{key} 预期 {tag}，实际 {response['runId']} {response['type']}")
    return response["payload"]


def request(ws, key, **payload):
    if "experiment" in payload:
        tag, reply = "protocol.chain", "protocol.chain.completed"
    elif "case" in payload:
        tag, reply = "protocol.test", "protocol.completed"
    else:
        tag, reply = "run.start", "run.completed"
    ws.send(json.dumps(dict(v=1, type=tag, runId=key, payload=dict(trusted=True, **payload)),
                       ensure_ascii=False, separators=(",", ":")))
    expect(ws, key, "run.accepted")
    return expect(ws, key, reply)


def layers(ws, work):
    """Replay the exact source comparisons through the packaged HTTP/WS server."""
    folder = work / "source-layers"
    if not folder.is_dir():  # Earlier integration builds have no composition API.
        require(not (work / "src/tests/core/recheck_layers.py").exists(), "缺少源码分层对照")
        return
    index = get("/api/v1/experiments")["experiments"]
    names = {"arp", "ethernet", "ppp", "fragments"}
    if (work / "src/contracts/v1/experiments/line-peer.experiment.json").exists():
        names.update({"line-peer", "ethernet-peer", "ppp-peer", "ipv4-peer", "ipv4-pieces",
                      "udp-peer", "dns-peer"})
    require({t["id"] for t in index} >= names, "解压版缺少组合实验模板")
    library = read_json(work / "src/scenarios/standard.library.json")
    for name in sorted(names | {"missing", "modified"}):
        experiment = read_json(folder / f"{name}.experiment.json")
        if not experiment.get("protocols", {}).get("programs"):
            experiment["protocols"] = library
        if name in names:
            actual = get("/api/v1/experiments/" + name)
            require(actual == experiment, f"模板 {name} 与源码不符")
        expected = read_json(folder / f"{name}.steps.json", result=True)["payload"]
        require(request(ws, "chain-" + name, experiment=experiment) == expected,
                f"组合实验 {name} 的输入、输出、差异或阻塞与源码不符")

    project = read_json(folder / "traffic.project.json")
    payload = request(ws, "mixed", project=project)
    require(payload == read_json(folder / "traffic.json", result=True)["payload"],
            "开启采集的混合整网回放与源码不符")
    case = read_json(folder / "case.json")
    seq = next(e["seq"] for e in payload["events"] if e["kind"] == "PROTOCOL"
               and e["data"].get("callback") == case["callback"]
               and e["data"].get("inputs") == case["inputs"])
    body = dict(project=project, message=app.message("run.completed", "mixed", **payload),
                seq=seq, part="experiment")
    select = Request(app.ORIGIN + "/api/v1/extract",
                     data=json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode(),
                     headers={"Content-Type": "application/json", "Origin": app.ORIGIN})
    with build_opener(ProxyHandler({})).open(select, timeout=30) as response:
        selected = json.load(response)
    step, = selected["steps"]
    require("trusted" not in selected and selected["protocols"] == read_json(folder / "library.json")
            and step["case"] == case and step["expect"] == read_json(folder / "result.json"),
            "按事件提取的程序、输入或原结果与命令行不符")
    result, = request(ws, "same", experiment=selected)["steps"]
    require(result["result"] == step["expect"] and result["differences"] == [], "原程序复测不一致")
    step["case"] = read_json(folder / "changed.json")
    changed, = request(ws, "changed", experiment=selected)["steps"]
    require(changed["result"] == read_json(folder / "changed.trial.json", result=True)["payload"]["result"]
            and changed["differences"] == ["action", "reason"], "修改输入后的复测对照不符")
    print("解压版服务与源码相符，四个模板、两组变体、混合整网采集、原样及修改后复测通过", flush=True)


def callbacks(ws, source):
    library = read_json(source / "scenarios/standard.library.json")
    require(get("/api/v1/protocols/standard") == library, "打包的协议库与源码不符")
    vectors = read_json(source / "contracts/v1/protocols/callback-cases.json")["cases"]
    vectors = [v for v in vectors if v["case"]["role"] in library["roles"].get(v["case"]["protocol"], {})]
    require(len(vectors) == 17, "缺少标准回调算例")
    corrupt = set()
    for i, vector in enumerate(vectors):
        case = vector["case"]
        actual = request(ws, f"trial-{i}", protocols=library, case=case)["result"]
        # Reason text is chosen by each implementation. Compare all other fields.
        expected = dict(vector["result"], reason=actual["reason"])
        require(actual == expected, f"{case['protocol']} {case['callback']} 输出不符")
        if case["callback"] == "on_decode":
            bad = deepcopy(case)
            raw = bytearray.fromhex(bad["inputs"]["raw"])
            raw[len(raw) // 2] ^= 1
            bad["inputs"]["raw"] = raw.hex()
            reply = request(ws, f"corrupt-{i}", protocols=library, case=bad)["result"]
            require(reply["action"] == "drop" and reply["payload"] is None, "损坏帧被错误接收")
            corrupt.add(case["protocol"])
    require(corrupt == {"ethernet", "ppp", "udp"}, "损坏输入覆盖不足")
    print("标准回调 17/17，损坏输入 3/3", flush=True)


def recover(ws):
    def slow(key):
        msg = protocol_test(key)
        lib = msg["payload"]["protocols"]
        lib["roles"]["arp"]["responder"] = "quiet-v1"
        program = next(p for p in lib["programs"] if p["id"] == "quiet-v1")
        program["source"] = ("class Program:\n"
                             "    def on_request(self, local_ip, sender_ip, sender_mac, now_ms):\n"
                             "        import time\n        time.sleep(60)\n")
        ws.send(json.dumps(msg))
        expect(ws, key, "run.accepted")

    start = monotonic()
    slow("slow")
    error = expect(ws, "slow", "run.error")
    require(error["code"] == "TIMEOUT" and monotonic() - start >= LIMITS["timeoutMs"] / 1000 - 0.1,
            "未按实际时限中止程序")
    for i in range(3):
        key = f"cancel-{i}"
        slow(key)
        ws.send(json.dumps(protocol_test(f"overlap-{i}")))
        require(expect(ws, f"overlap-{i}", "run.error")["code"] == "BUSY", "并发限制失效")
        ws.send(json.dumps(app.message("run.cancel", key)))
        expect(ws, key, "run.cancelled")
        require(get("/api/v1/health")["status"] == "ready", "取消后未释放服务")
    ws.send(json.dumps(protocol_test("retry")))
    expect(ws, "retry", "run.accepted")
    require(expect(ws, "retry", "protocol.completed")["result"]["action"] == "reply", "同连接重跑失败")
    slow("disconnect")


def browser_checks(work, port):
    """Run the same Studio workflows against our packaged listener, never the default port."""
    if type(port) is not int or not 49152 <= port <= 65535:
        raise ValueError("浏览器复测请指定 49152 至 65535 的独立端口")
    script = work / "src/tests/studio/live.mjs"
    if "--native-port" not in script.read_text("utf-8"):
        raise ValueError("此版浏览器脚本不支持显式端口")
    env = dict(os.environ, STUDIO_TEST_PORT=str(port), STUDIO_LAB_ROOT=str(work / "src"))
    suites = ["traffic", "capture", "chain"]
    if script.with_name("peers-live.mjs").is_file():
        suites += ["devices", "peers", "services"]
    if script.with_name("study-live.mjs").is_file():
        suites.append("study")
        if "--challenges" in script.read_text("utf-8"):
            suites.append("challenges")
    if script.with_name("steps-live.mjs").is_file():
        suites.append("steps")
    if script.with_name("extensions-live.mjs").is_file():
        suites.append("extensions")
    for suite in suites:
        print(f"浏览器复测 {suite}", flush=True)
        subprocess.run(["node", script, "--running", "--native-port", "--" + suite],
                       cwd=work / "src", env=env, check=True, timeout=300)
    builder = Path(__file__).resolve().with_name("recheck_build.mjs")
    subprocess.run(["node", builder, "--trusted-local"], cwd=work / "src", env=env, check=True, timeout=420)
    print(f"已在本机 {port} 端口通过解压版 {len(suites)} 组实验和空白建网的浏览器检查", flush=True)


def main():
    parser = argparse.ArgumentParser(description="在本机复测已审阅的 Windows 集成包，默认测试双击入口")
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--run", type=Path, required=True, help="含 manifest.json 的联调目录")
    parser.add_argument("--exe", type=Path, help="另行解压的同版 NetworkLab.exe")
    parser.add_argument("--port", type=int, help="另起指定端口的命令行服务，不打开浏览器")
    parser.add_argument("--browser", action="store_true", help="核对脱机图表，在独立端口验证业务、采集、组合实验和空白建网")
    args = parser.parse_args()
    if args.browser and not (args.port and 49152 <= args.port <= 65535):
        parser.error("--browser 需要 --port 49152 至 65535")
    work = args.run.resolve()
    manifest = read_json(work / "manifest.json")
    require(manifest.get("recordingsStatus") == "verified" and "B" in manifest["included"],
            "需要已完成回放核对的三方联调结果")
    exe = args.exe.resolve() if args.exe else work / "unpacked/NetworkLab-Integration/可直接运行程序/NetworkLab.exe"
    if args.browser and "five-layers" in manifest.get("deviceCases", {}):
        checker = Path(__file__).resolve().with_name("recheck_instruments.mjs")
        page = exe.parent / "_internal/studio/dist/index.html"
        print("脱机核对五层仪表、波形、时延和拓扑", flush=True)
        subprocess.run(["node", checker, work, page], check=True, timeout=300)
    with desktop(exe, work, args.port):
        if args.browser:
            browser_checks(work, args.port)
        with session() as ws:
            callbacks(ws, work / "src")
            layers(ws, work)
            recover(ws)
        deadline = monotonic() + 5
        while get("/api/v1/health")["status"] != "ready":
            require(monotonic() < deadline, "断开连接未释放服务")
            sleep(0.05)
        print("超时、并发拒绝、三次取消、同连接重跑及断开释放通过", flush=True)
        count = events = 0
        with session() as ws:
            batches = [("source-results", "cases"), ("source-roles", "roleCases")]
            if "deviceCases" in manifest:
                batches.append(("source-devices", "deviceCases"))
            for group, field in batches:
                folder = work / group
                cases = _results(folder)
                require(cases.keys() == manifest[field].keys(), "回放清单与文件不一致")
                for name in cases:
                    project = read_json(folder / f"{name}.project.json")
                    expected = read_json(folder / f"{name}.json", result=True)["payload"]
                    actual = request(ws, f"run-{count}", project=project)
                    require(actual == expected, f"{group}/{name} WebSocket 与源码回放不同")
                    count += 1
                    events += len(actual["events"])
        require(count >= 25, "工程回放覆盖不足")
        print(f"重连后 {count} 组回放、{events} 个事件与源码一致")


if __name__ == "__main__":
    main()
