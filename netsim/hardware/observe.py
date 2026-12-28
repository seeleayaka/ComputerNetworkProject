"""Read-only inspection of a device at a v1 replay cursor. Never run a program."""
from collections import Counter
from copy import deepcopy
from dataclasses import asdict

from netsim.core.topology import assemble
from netsim.wire import WireError, validate_message

from . import describe_node


def _check_ports(project, initial):
    ports, _ = assemble(project)
    links = {link["id"]: link for link in project["links"]}
    if set(initial["nodes"]) != ports.keys() or set(initial["links"]) != links.keys():
        raise WireError(None, "回放的设备或链路与工程不一致")
    # Preheat can bring cables up and increment their epoch before seq 1.
    states = {key: dict(up=link["up"], epoch=0) for key, link in links.items()}
    for change in project["actions"]:
        if change["tMs"] < 0:
            state = states[change["linkId"]]
            if state["up"] != change["up"]:
                state.update(up=change["up"], epoch=state["epoch"] + 1)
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
    versions = {node["id"]: node["bindings"] for node in project["nodes"]}
    flows = {flow["id"]: flow for flow in project["flows"]}
    if sum(flow["count"] for flow in flows.values()) != result["metrics"]["sent"]:
        raise WireError(None, "回放的原报数量与工程不一致")
    for event in result["events"]:
        kind, node, data = event["kind"], event["nodeId"], event["data"]
        bound = versions.get(node, {})
        if kind == "SWITCH" and data["programId"] != bound.get("bridge"):
            raise WireError(None, "交换程序版本与回放不符", nodeId=node)
        if kind == "RIP_RX" and any(e["programId"] != bound.get("rip") for e in data["entries"]):
            raise WireError(None, "路由程序版本与回放不符", nodeId=node)
        if kind in ("TX", "RX", "WIRE_DROP"):
            link = links[data["linkId"]]
            if (data["from"], data["to"]) not in ((link["a"], link["b"]), (link["b"], link["a"])):
                raise WireError(None, "帧端点与工程接线不符")
            if kind == "TX":
                duration = (data["frameBytes"] * 8 + link["rateKbps"] - 1) // link["rateKbps"]
                if data["txMs"] != duration or data["delayMs"] != link["delayMs"]:
                    raise WireError(None, "帧时序与工程链路参数不符")
        if kind == "SEND":
            flow, n = flows.get(data["flowId"]), data["ordinal"]
            if (flow is None or flow["source"] != node or n > flow["count"]
                    or event["tMs"] != flow["startMs"] + (n - 1) * flow["intervalMs"]
                    or any(data[k] != flow[k] for k in ("ipBytes", "ttl", "df"))):
                raise WireError(None, "发包记录与工程流量不符")
            nodes = result["initial"]["nodes"]
            for field, ref in (("src", "source"), ("dst", "target")):
                port, = nodes[flow[ref]]["ports"].values()
                if data[field] != port["ip"]:
                    raise WireError(None, "发包地址与工程流量不符")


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
    links = _check_ports(project, result["initial"])
    _check_events(project, result, links)
    state = deepcopy(result["initial"])
    counts = Counter()
    for event in events[:seq]:
        if event["nodeId"] == node_id:
            counts[event["kind"]] += 1
        # v1 validation permits only whole local tables or existing port/link
        # fields. No eval, arbitrary attributes, list indexing or code import.
        for change in event["data"].get("patch", ()):
            *keys, field = change["path"].split("/")[1:]
            target = state
            for key in keys:
                target = target[key]
            target[field] = change["value"]
    card = describe_node(project, node_id, snapshot=state)
    for item in card["physical"]["ports"]:
        if link := item["connection"]:
            link["state"] = state["links"][link["linkId"]]
    card["cursor"] = dict(
        build=result["build"], runId=message["runId"], seq=seq,
        tMs=events[seq - 1]["tMs"] if seq else 0, counts=dict(counts),
    )
    return card
