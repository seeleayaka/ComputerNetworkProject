"""Integrated comparisons for 408 layers, each using the same editable project format."""
from copy import deepcopy

from netsim.extract import extract
from netsim.report import report
from netsim.runner.chain import chain
from netsim.wire import WireError, validate_message
from netsim.wire.files import read_json
from .recheck_roles import ROOT, require


def scenario(name):
    return read_json(ROOT / f"scenarios/roles-{name}.project.json")


def node(project, name):
    return next(n for n in project["nodes"] if n["id"] == name)


def choose(project, name, protocol, role, program):
    roles = node(project, name).setdefault("protocolRoles", {})
    roles.setdefault(protocol, {})[role] = program


def program(project, protocol):
    library = read_json(ROOT / f"contracts/v1/experiments/{protocol}-peer.experiment.json")["protocols"]
    p, = library["programs"]
    project["protocols"]["programs"].append(p)
    return p["id"]


def scenarios():
    # Keep the single-variable variants next to their original editable input.
    yield "udp-versions", scenario("lan")
    lan = scenario("lan")
    choose(lan, "B", "udp", "receive", None)
    yield "udp-one-off", lan
    flood = deepcopy(lan)
    flood["flows"] = [dict(flood["flows"][0], count=1)]
    choose(flood, "C", "line", "receive", None)
    bridge = next(p for p in flood["protocols"]["programs"] if p["protocol"] == "bridge")
    bridge["source"] = bridge["source"].replace('"learn": True', '"learn": False')
    yield "udp-flood", flood
    yield "rip-idle", scenario("rip")
    rip = scenario("rip")
    link = next(item for item in rip["links"] if item["a"]["portId"] == item["b"]["portId"] == "wan")
    rip["actions"] = [dict(linkId=link["id"], up=False, tMs=1000),
                      dict(linkId=link["id"], up=True, tMs=2500)]
    yield "rip-outage", rip
    warm = scenario("rip")
    warm["settings"]["warmupMs"] = 100
    r1 = node(warm, "R1")
    next(p for p in r1["ports"] if p["id"] == "wan")["mtu"] = 68
    r1["ports"].append(dict(r1["ports"][0], id="lan2", ip="192.168.30.1"))
    h1 = node(warm, "H1")
    warm["nodes"].append(dict(h1, id="H3", y=360, ports=[
        dict(h1["ports"][0], ip="192.168.30.10", gateway="192.168.30.1")]))
    warm["links"].append(dict(id="H3-R1", a=dict(nodeId="H3", portId="eth0"),
                              b=dict(nodeId="R1", portId="lan2"), rateKbps=1000, delayMs=50, up=True))
    next(item for item in warm["links"] if item["id"] == link["id"])["rateKbps"] = 2
    manchester = program(warm, "line")
    warm["protocols"]["roles"]["line"] = dict(send=manchester, receive=manchester)
    yield "rip-preheat", warm
    yield "line-native", scenario("builtin")
    line = scenario("builtin")
    line["protocols"] = dict(format="python-lab-protocols", version=1, roles={}, programs=[])
    codec = program(line, "line")
    for endpoint in ("A", "B"):
        for role in ("send", "receive"):
            choose(line, endpoint, "line", role, codec)
    yield "line-pair", line
    disabled = deepcopy(line)
    choose(disabled, "B", "line", "receive", None)
    yield "line-off", disabled
    mismatch = deepcopy(line)
    del node(mismatch, "B")["protocolRoles"]["line"]["receive"]
    yield "line-mismatch", mismatch
    yield "dns-native", scenario("dns")
    off = scenario("dns")
    choose(off, "H2", "dns", "responder", None)
    yield "dns-off", off
    lost = scenario("dns")
    lost["settings"]["dropOnce"] = dict(nodeId="R2", portId="wan", flowId="lookup", ordinal=1, fragmentIndex=2)
    yield "dns-lost-reply", lost
    ignored = scenario("dns")
    program(ignored, "dns")
    client = ignored["protocols"]["programs"][-1]
    client["id"], client["name"] = "dns-ignore", "忽略应答的客户端"
    client["source"] = client["source"].split("    def on_response(")[0] + (
        "    def on_response(self, raw, name, txid, now_ms):\n"
        "        return dict(action='ignore', address=None, reason='实验中主动忽略应答')\n")
    choose(ignored, "H1", "dns", "initiator", client["id"])
    yield "dns-client-ignore", ignored
    # Globally select the reviewed codecs. Only hosts run DNS. The same line
    # code is applied to every hop, including the two routers' PPP interfaces.
    stack = scenario("dns")
    stack["protocols"] = read_json(ROOT / "scenarios/standard.library.json")
    code = program(stack, "line")
    stack["protocols"]["roles"]["line"] = dict(send=code, receive=code)
    dns = program(stack, "dns")
    choose(stack, "H1", "dns", "initiator", dns)
    choose(stack, "H2", "dns", "responder", dns)
    yield "five-layers", stack
    split = deepcopy(stack)
    split["flows"][0]["traffic"]["name"] = "n" * 63
    split["flows"][0]["ipBytes"] = 109
    for p in node(split, "R1")["ports"]:
        if p["id"] == "wan":
            p["mtu"] = 68
    yield "five-fragmented", split


def _retest(project, envelope, calls):
    seen = set()
    for item in calls:
        data = item["data"]
        key = (data["protocol"], data["callback"])
        if key in seen or key[0] not in ("line", "dns"):
            continue
        seen.add(key)
        require(data["programId"] and not data.get("builtin"), f"没有使用所选程序 {key}")
        original = extract(envelope, project, seq=item["seq"], part="experiment")
        step, = chain(dict(experiment=original))["steps"]
        require(step["programId"] == data["programId"] and step["inputs"] == data["inputs"]
                and step["differences"] == [], f"整网提取后输入输出不一致 {key}")
    require(seen == {("line", "on_encode"), ("line", "on_decode"), ("dns", "on_query"),
                     ("dns", "on_request"), ("dns", "on_response")}, "缺少可复测的物理层或应用层回调")


def _dns(name, summary, envelope, project, calls):
    client, absent = summary["dns"]
    if name == "dns-off":
        require(all(item["phase"] == "lost" for item in summary["dns"]), "禁用服务端仍收到应答")
        return
    if name == "dns-client-ignore":
        for client in summary["dns"]:
            require(client["phase"] == "client_ignored" and client["address"] is None
                    and client["rttMs"] is None, "客户端忽略应答与回程丢失未区分")
            seq = client["clientDecisionSeq"]
            before = report(envelope, seq=seq - 1)["dns"]
            row = next(e for e in before if e["traceId"] == client["traceId"])
            require(row["phase"] == "reply" and "clientDecisionSeq" not in row, "游标提前泄露忽略决定")
        return
    require(absent["phase"] == "returned" and absent["address"] is None and absent["rttMs"],
            "名称不存在也应收到响应")
    if name == "dns-lost-reply":
        require(client["phase"] == "reply" and client["rttMs"] is None and client["address"] is None,
                "回程丢片不应被算成已解析")
        group, = summary["fragmentRx"]
        require(group["direction"] == "reply" and group["unseenRanges"] == [[48, 50]],
                "应答缺片范围错误")
        return
    require(client["phase"] == "returned" and client["address"] == "192.0.2.7" and client["rttMs"],
            "正向应答与本机记录不符")
    before = report(envelope, seq=client["events"][-1] - 1)["dns"][0]
    require(before["address"] is None and before["rttMs"] is None, "提前显示了解析结果")
    if name.startswith("five-"):
        protocols = {e["data"]["protocol"] for e in calls if e["traceId"] == client["traceId"]}
        require(protocols >= {"dns", "udp", "ipv4", "ethernet", "ppp", "line"}, "缺少真实跨层调用")
        if name == "five-layers":
            _retest(project, envelope, calls)
        else:
            groups = {g["direction"]: g for g in summary["fragmentRx"]}
            require({k: v["payloadBytes"] for k, v in groups.items()} == {"request": 89, "reply": 105}
                    and all(not g["unseenRanges"] for g in groups.values()), "双向分片与接收记录不一致")


def _reject_tampering(name, envelope):
    """Contradict one observation without executing the program or editing old evidence."""
    def require_rejection(broken, label):
        try:
            validate_message(broken)
        except WireError:
            return
        raise AssertionError(f"{name} 接受了矛盾的回放记录：{label}")

    if name == "udp-one-off":
        # Both roles are disabled. The selection alone no longer tells us
        # which one ran into a disabled gate. Its local DROP still does.
        changed = deepcopy(envelope)
        changed["payload"]["deviceRoles"]["B"]["udp"]["send"] = None
        validate_message(changed)
        gate = next(e for e in changed["payload"]["events"] if e["kind"] == "PROTOCOL_OFF"
                    and e["nodeId"] == "B" and e["data"]["protocol"] == "udp")
        gate["data"]["role"] = "send"
        require_rejection(changed, "关闭方向")
        changed["payload"]["events"][gate["seq"]]["parentSeq"] = gate["parentSeq"]
        require_rejection(changed, "丢弃绕开停用事件")
    if name == "udp-versions":
        broken = deepcopy(envelope)
        row = next(e for e in broken["payload"]["events"] if e["kind"] == "PROTOCOL"
                   and e["data"]["protocol"] == "udp" and e["data"]["role"] == "receive")
        row["data"].update(action="drop", outputs=dict(src_port=None, dst_port=None, payload=None))
        require_rejection(broken, "拒收后仍由同一次调用交付")
    if name in ("line-native", "five-layers"):
        broken = deepcopy(envelope)
        row = next(e for e in broken["payload"]["events"] if e["kind"] == "PROTOCOL"
                   and e["data"]["protocol"] == "udp" and e["data"]["role"] == "send"
                   and e["traceId"] == "packet-1")
        sender = row["nodeId"]
        row["nodeId"] = "B" if name == "line-native" else "H2"
        require_rejection(broken, "对端代发")
        row["nodeId"] = sender
        row["data"].update(action="drop", outputs=dict(raw=None))
        require_rejection(broken, "拒发后仍继续封装")
    if name != "line-native":
        return
    for label, change in [
        ("错误设备", lambda e: e.update(nodeId="A")),
        ("接收字节", lambda e: e["data"]["inputs"].update(raw="00")),
        ("目的端口", lambda e: e["data"]["outputs"].update(dst_port=9800)),
        ("解码载荷", lambda e: e["data"]["outputs"].update(payload="deadbeef")),
        ("内置处理拒收有效报文", lambda e: e["data"].update(
            action="drop", outputs=dict(src_port=None, dst_port=None, payload=None))),
    ]:
        broken = deepcopy(envelope)
        row = next(e for e in broken["payload"]["events"] if e["kind"] == "PROTOCOL"
                   and e["data"]["protocol"] == "udp" and e["data"]["role"] == "receive")
        change(row)
        require_rejection(broken, label)


def check(name, project, envelope):
    summary = report(envelope, project=project)
    _reject_tampering(name, envelope)
    metrics = summary["metrics"]
    events = envelope["payload"]["events"]
    calls = [e for e in events if e["kind"] == "PROTOCOL"]
    if name == "udp-flood":
        expected = 0
        lost, = [e for e in events if e["kind"] == "LOST"]
        require(lost["nodeId"] == "B" and lost["data"]["reason"] == "disabled_udp_receive"
                and metrics["packets"][0]["path"] == ["A", "S1", "B"]
                and any(e["nodeId"] == "C" and e["kind"] == "DROP" and e["seq"] > lost["parentSeq"]
                        for e in events), "旁听设备覆盖了目标主机的失败原因或没有产生泛洪副本")
    elif name.startswith("udp-"):
        expected = 4 if name == "udp-versions" else 2
        versions = {(e["nodeId"], e["data"]["programId"]) for e in calls
                    if (e["data"]["protocol"], e["data"]["role"]) == ("udp", "receive")}
        want = {("C", "count-udp-v2")}
        if name == "udp-versions":
            want.add(("B", "std-udp"))
        require(versions == want, "两台接收设备的版本未隔离")
    elif name.startswith("rip-"):
        expected = 0
        require(metrics["sent"] == 0 and not project["flows"] and any(e["kind"] == "RIP_RX" for e in events)
                and any(e["kind"] == "ROUTE" for e in events), "零业务流时未观察到路由控制交换")
        if name == "rip-outage":
            require([e["data"]["up"] for e in events if e["kind"] == "LINK"] == [False, True],
                    "缺少断线或恢复")
        if name == "rip-preheat":
            tx, = [e for e in events if e["kind"] == "TX" and e["data"]["queuedMs"] > e["tMs"]]
            require(tx["parentSeq"] is None and tx["tMs"] - tx["data"]["queuedMs"] == -100
                    and len(tx["data"]["preheatLevels"]) == 4 * tx["data"]["frameBytes"],
                    "预热期编码的排队帧缺少电平样值")
    elif name.startswith("line-"):
        expected = int(name in ("line-native", "line-pair"))
        if name == "line-native":
            require(all(e["data"]["builtin"] for e in calls), "未选程序时应观测内置处理")
        if name == "line-pair":
            encode = [e["data"] for e in calls if e["data"]["protocol"] == "line"
                      and e["data"]["role"] == "send"]
            require(encode and all(len(d["outputs"]["raw"]) == 2 * len(d["inputs"]["payload"])
                                   for d in encode), "物理层没有产生双倍的样值")
        if not expected:
            reason = "disabled_line_receive" if name == "line-off" else "line_decode_mismatch"
            require(any(e["kind"] == "DROP" and e["data"]["reason"] == reason for e in events),
                    "物理层未在本端停止")
    else:
        expected = 0 if name == "dns-off" else 2
        _dns(name, summary, envelope, project, calls)
    require(metrics["delivered"] == expected and not metrics["pending"], f"{name} 交付状态错误")
    return [metrics[k] for k in ("sent", "delivered", "lost", "fragments")]
