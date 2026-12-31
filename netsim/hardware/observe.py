"""Read-only inspection of a device at a v1 replay cursor. Never run a program."""
from collections import Counter
from copy import deepcopy
from dataclasses import asdict

from netsim.core.plan import UNMATCHED_DROP, initial_links, observation_ms
from .schedule import schedule as verified_schedule
from netsim.core.topology import assemble
from netsim.wire import WireError, validate_message
from netsim.wire.calls import input_digest, source_digests
from netsim.wire.library import DEVICE_ROLES, active_roles, device_roles, effective_bindings, roles_of

from . import describe_node
from .readings import ReadingCheck


def _check_ports(project, initial):
    ports, _ = assemble(project)
    links = {link["id"]: link for link in project["links"]}
    if set(initial["nodes"]) != ports.keys() or set(initial["links"]) != links.keys():
        raise WireError(None, "回放的设备或链路与工程不一致")
    # Preheat can bring cables up and increment their epoch before seq 1.
    states = initial_links(project)
    if states != initial["links"]:
        raise WireError(None, "回放的初始链路状态与工程不一致")
    online = {
        (link[side]["nodeId"], link[side]["portId"])
        for key, link in links.items() if states[key]["up"] for side in ("a", "b")
    }
    for node, items in ports.items():
        expected = {}
        for name, port in items.items():
            row = asdict(port)
            del row["id"]
            row["up"] = (node, name) in online
            expected[name] = row
        if initial["nodes"][node]["ports"] != expected:
            raise WireError(None, "回放的端口或地址与工程不一致", nodeId=node)
    return links


def _check_events(project, result, links):
    versions = {node["id"]: effective_bindings(project, node) for node in project["nodes"]}
    roles = roles_of(project)
    if roles != result.get("protocolRoles", {}):
        raise WireError("/protocols/roles", "协议角色与回放版本不符")
    if device_roles(project) != result.get("deviceRoles", {}):
        raise WireError("/payload/deviceRoles", "本机协议选择与回放版本不符")
    native = project["settings"].get("captureBuiltins", False)
    if native != result.get("captureBuiltins", False):
        raise WireError("/settings/captureBuiltins", "内置处理采集设置与回放不符")
    selected = {n["id"]: active_roles(project, n) for n in project["nodes"]}
    supported = {n["id"]: DEVICE_ROLES[n["type"]] for n in project["nodes"]}
    expected, schedule = verified_schedule(project, result)
    changes = [c for c in schedule if c["tMs"] >= 0]
    # A transmission started before zero has no TX in the visible replay.
    # The project supplies the missing lower bound and preheat transitions.
    starts = {(key, 0): -project["settings"]["warmupMs"] for key in links}
    starts.update({(c["linkId"], c["epoch"]): c["tMs"] for c in schedule})
    transmitters = set()
    if len(expected) != result["metrics"]["sent"]:
        raise WireError(None, "回放的原报数量与工程不一致")
    if result["endMs"] < observation_ms(project):
        raise WireError(None, "回放在最短观察窗之前结束")
    target = {}
    readings = ReadingCheck(project, result["events"])
    position = 0
    for event in result["events"]:
        kind, node, data = event["kind"], event["nodeId"], event["data"]
        bound = versions.get(node, {})
        # Legacy registries can advertise extra global codecs. Enforce the
        # physical device matrix for device-specific choices and observations.
        if ((native or node in result.get("deviceRoles", {})) and kind in ("PROTOCOL", "PROTOCOL_OFF")
                and not (data.get("controlSeq") and data["protocol"] in readings.items)
                and data["role"] not in supported.get(node, {}).get(data["protocol"], ())):
            raise WireError(f"/payload/events/{event['seq'] - 1}", "设备不支持记录中的协议角色", nodeId=node)
        if (kind == "PROTOCOL" and data["protocol"] == "arp" and data.get("inputs")
                and data["callback"] in ("on_reply", "on_request")
                and (project["settings"]["coldArp"] or project["settings"]["warmupMs"] == 0)):
            parent = result["events"][event["parentSeq"] - 1] if event["parentSeq"] else None
            while parent and parent["kind"] == "PROTOCOL":
                parent = result["events"][parent["parentSeq"] - 1] if parent["parentSeq"] else None
            if not parent or parent["kind"] != "RX":
                raise WireError(f"/payload/events/{event['seq'] - 1}", "冷启动的 ARP 采集缺少本机收帧")
        if (kind == "ARP" and (native or "initiator" in selected.get(node, {}).get("arp", {}))
                and data["op"] == "request"
                and data["outcome"] in ("sent", "skipped")):
            parent = result["events"][event["parentSeq"] - 1] if event["parentSeq"] else None
            action = "request" if data["outcome"] == "sent" else "skip"
            if (not parent or parent["kind"] != "PROTOCOL" or parent["nodeId"] != node
                    or parent["portId"] != event["portId"] or parent["traceId"] != event["traceId"]
                    or parent["data"]["callback"] != "on_resolve" or parent["data"]["action"] != action):
                raise WireError("/protocols/roles/arp/initiator", "ARP 请求缺少对应的发起决策", nodeId=node)
        if kind == "SWITCH" and data["programId"] != bound.get("bridge"):
            raise WireError(None, "交换程序版本与回放不符", nodeId=node)
        if kind == "RIP_RX" and any(e["programId"] != bound.get("rip") for e in data["entries"]):
            raise WireError(None, "路由程序版本与回放不符", nodeId=node)
        if kind == "LINK":
            change = dict(tMs=event["tMs"], linkId=data["linkId"], up=data["up"], epoch=data["epoch"])
            link = links[data["linkId"]]
            ports = {f"/nodes/{end['nodeId']}/ports/{end['portId']}/up" for end in (link["a"], link["b"])}
            if (position >= len(changes) or change != changes[position]
                    or not ports.issubset(item["path"] for item in data["patch"])):
                raise WireError(None, "回放的通断动作与工程不符")
            position += 1
        if kind in ("TX", "RX", "WIRE_DROP"):
            link = links[data["linkId"]]
            if (data["from"], data["to"]) not in ((link["a"], link["b"]), (link["b"], link["a"])):
                raise WireError(None, "帧端点与工程接线不符")
            duration = (data["frameBytes"] * 8 + link["rateKbps"] - 1) // link["rateKbps"]
            generation = data["linkId"], data["epoch"]
            start = starts[generation]
            if kind == "TX":
                if data["txMs"] != duration or data["delayMs"] != link["delayMs"]:
                    raise WireError(None, "帧时序与工程链路参数不符")
                direction = generation, node
                if (event["tMs"] - data["queuedMs"] < start
                        or (data["queuedMs"] and start >= 0 and direction not in transmitters)):
                    raise WireError(None, "排队时间与预热及链路通断不符")
                transmitters.add(direction)
            elif (kind == "WIRE_DROP" and data["reason"] == "link_changed_in_flight"
                  and event["parentSeq"] is None):
                sent = event["tMs"] - duration - link["delayMs"]
                stop = starts.get((data["linkId"], data["epoch"] + 1), 0)
                if not start <= sent < min(stop, 0):
                    raise WireError(None, "在途丢帧缺少对应的预热发送时刻")
        if kind == "SEND":
            when, flow, ordinal = expected[data["packetId"] - 1]
            if (flow["id"] != data["flowId"] or flow["source"] != node
                    or data["ordinal"] != ordinal or event["tMs"] != when
                    or data.get("traffic") != flow.get("traffic") or data.get("dstMac") != flow.get("dstMac")
                    or any(data[k] != flow[k] for k in ("ipBytes", "ttl", "df"))):
                raise WireError(None, "发包记录与工程流量不符")
            target[event["traceId"]] = flow["target"]
            readings.flows[event["traceId"]] = flow
            nodes = result["initial"]["nodes"]
            for field, ref in (("src", "source"), ("dst", "target")):
                ports = nodes[flow[ref]]["ports"]
                pid = flow.get(ref + "PortId") or next(iter(ports))
                if data[field] != ports[pid]["ip"] or field == "src" and event["portId"] != pid:
                    raise WireError(None, "发包地址与工程流量不符")
        if kind == "DELIVER" and node != target[event["traceId"]]:
            raise WireError(None, "交付主机与工程流量不符")
        readings.check(event)
    if position != len(changes):
        raise WireError(None, "回放缺少工程中的通断动作")


def _fragment_index(events, tx):
    """Follow the local SPLIT across ARP lookup/resume, not across control frames."""
    data = tx["data"]
    frame = data.get("frameHex", "")
    if tx["kind"] == "HANDOFF" and data["service"] != "network":
        return None
    if tx["kind"] == "HANDOFF" or data.get("medium") == "ethernet" and frame[24:30] == "080045":
        sent = data["raw"][:40] if tx["kind"] == "HANDOFF" else frame[28:68]
        # An ARP reply can be the immediate parent of several waiting frames.
        # The full 20-byte IP header identifies the exact output of the split.
        for event in reversed(events[:tx["seq"] - 1]):
            if (event["kind"] == "SPLIT" and event["traceId"] == tx["traceId"]
                    and event["nodeId"] == tx["nodeId"] and event["data"]["egress"] == tx["portId"]):
                for i, header in enumerate(event["data"]["headersOut"], 1):
                    if header["hex"].lower() == sent.lower():
                        return i
        return None
    origin, counts = {}, Counter()
    for event in events:
        if event["seq"] > tx["seq"]:
            break
        if event["traceId"] != tx["traceId"] or event["nodeId"] != tx["nodeId"]:
            continue
        kind, data = event["kind"], event["data"]
        if kind == "SPLIT":
            if data["egress"] == tx["portId"]:
                origin[event["seq"]] = event
            continue
        split = origin.get(event["parentSeq"])
        if split is None:
            continue
        if kind == "TX" or (kind == "WIRE_DROP" and data["reason"] in ("link_down", "link_changed_in_queue")):
            parent = events[event["parentSeq"] - 1]
            if parent["kind"] == "ARP" and parent["data"]["outcome"] == "sent":
                continue
            if event["portId"] == tx["portId"]:
                counts[split["seq"]] += 1
                if event["seq"] == tx["seq"]:
                    index = counts[split["seq"]]
                    return index if index <= len(split["data"]["headersOut"]) else None
        elif kind not in ("RX", "WIRE_DROP", "RIP_RX", "RIP_TX", "ICMP"):
            origin[event["seq"]] = split
    return None


def _check_injection(project, result):
    spec = project["settings"].get("dropOnce")
    events = result["events"]
    injected = [e for e in events if e["kind"] in ("WIRE_DROP", "HANDOFF")
                and e["data"].get("reason") == "injected"]
    missed = UNMATCHED_DROP in result["warnings"]
    if not injected and bool(spec) == missed:
        return
    if spec and not missed and len(injected) == 1:
        # Transport validation matched the drop to its send event. The drop
        # itself is recorded at the peer, not at the configured egress.
        tx = events[injected[0]["parentSeq"] - 1]
        send = next((e for e in events if e["kind"] == "SEND" and e["traceId"] == tx["traceId"]), None)
        if (send is not None and send["seq"] < tx["seq"] and
                spec == dict(flowId=send["data"]["flowId"], ordinal=send["data"]["ordinal"],
                             nodeId=tx["nodeId"], portId=tx["portId"],
                             fragmentIndex=_fragment_index(events, tx))):
            return
    raise WireError("/settings/dropOnce", "回放的注入丢片与工程的 dropOnce 不符")


def _check_provenance(project, result, require_digest):
    digests = source_digests(project) if project["settings"].get("captureInputs") else None
    if digests != result.get("sourceDigests"):
        raise WireError("/settings/captureInputs", "采集设置或程序源码与回放不一致")
    if require_digest and result.get("inputDigest") != input_digest(project):
        raise WireError("/message/payload/inputDigest", "回放摘要与冻结输入不一致")
    if result.get("inputDigest") and project["settings"]["warmupMs"] == 0:
        for key, node in result["initial"]["nodes"].items():
            if any(node[table] for table in ("arp", "fdb", "routes", "reassembly")):
                raise WireError(f"/payload/initial/nodes/{key}", "无预热的初态不能含已学到的表项", nodeId=key)


def verify_prefix(project, result):
    """An interrupted round has no final schedule, packet metrics or totals."""
    _check_provenance(project, result, True)
    if (result.get("lab") != project.get("lab") or roles_of(project) != result.get("protocolRoles", {})
            or device_roles(project) != result.get("deviceRoles", {})
            or project["settings"].get("captureBuiltins", False) != result.get("captureBuiltins", False)):
        raise WireError("/message/payload/partial", "中断证据与实验设置不符")
    _check_ports(project, result["initial"])
    readings = ReadingCheck(project, result["events"])
    flows = {row["id"]: row for row in project["flows"]}
    for event in result["events"]:
        if event["kind"] == "SEND":
            data = event["data"]
            flow = flows.get(data["flowId"])
            if (not flow or flow["source"] != event["nodeId"] or data["ordinal"] > flow["count"]
                    or any(data.get(k) != flow.get(k) for k in ("traffic", "ipBytes", "ttl", "df", "dstMac"))):
                raise WireError("/message/payload/partial", "中断前的发包与工程不符")
            readings.flows[event["traceId"]] = flow
        readings.check(event)


def verify_project(project, result, *, require_digest=False):
    """Pair a validated run.completed payload with its submitted project."""
    _check_provenance(project, result, require_digest)
    _check_events(project, result, _check_ports(project, result["initial"]))
    _check_injection(project, result)
    if not require_digest and result.get("inputDigest") is not None and result["inputDigest"] != input_digest(project):
        raise WireError("/message/payload/inputDigest", "回放摘要与冻结输入不一致")


def state_at(initial, events):
    """Apply validated table/port patches through a single inclusive cursor."""
    state = deepcopy(initial)
    for event in events:
        for change in event["data"].get("patch", ()):
            *keys, field = change["path"].split("/")[1:]
            target = state
            for key in keys:
                target = target[key]
            target[field] = change["value"]
    return state


def inspect_node(project: dict, node_id: str, message: dict, *, seq: int | None = None) -> dict:
    """Return a device card with only the state and counts through seq (0 = initial)."""
    validate_message(message)
    if message["type"] != "run.completed":
        raise WireError(None, "仅支持 run.completed 结果")
    result = message["payload"]
    events = result["events"]
    if seq is None:
        seq = len(events)
    if type(seq) is not int or not 0 <= seq <= len(events):
        raise WireError(None, f"游标须为 0 到 {len(events)} 之间的整数")
    verify_project(project, result)
    visible = events[:seq]
    state = state_at(result["initial"], visible)
    counts = Counter(e["kind"] for e in visible if e["nodeId"] == node_id)
    card = describe_node(project, node_id, snapshot=state)
    for item in card["physical"]["ports"]:
        if link := item["connection"]:
            link["state"] = state["links"][link["linkId"]]
    card["cursor"] = dict(
        build=result["build"], runId=message["runId"], seq=seq,
        tMs=events[seq - 1]["tMs"] if seq else 0, counts=dict(counts),
    )
    return card
