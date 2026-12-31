"""Reconstruct one-shot schedules from the evidence, without executing a policy."""
from collections import Counter

from netsim.core.plan import Carrier, transitions, transmissions
from netsim.wire import WireError
from netsim.wire.lab import matches


def schedule(project, result):
    lab = project.get("lab")
    if lab != result.get("lab"):
        raise WireError("/lab", "实验选配或输入与回放不符")
    if not lab:
        return list(transmissions(project)), list(transitions(project))
    events = result["events"]
    end = lab["endMs"]
    if result["endMs"] != end:
        raise WireError("/lab/endMs", "实验截止时间与回放不符")
    triggered = {}
    sent = {e["traceId"]: e for e in events if e["kind"] == "SEND"}
    for e in events:
        if e["kind"] == "TRIGGER":
            key = e["data"]["group"], e["data"]["index"]
            if key in triggered:
                raise WireError("/lab", "单次条件被重复触发")
            triggered[key] = e
    actions = []
    flows = []
    inputs = {}
    controls = {}
    commands = (project.get("runtime") or {}).get("controls", [])
    for group, items in (("actions", project["actions"]), ("flows", project["flows"]), ("inputs", lab["inputs"]),
                         ("controls", commands)):
        for index, item in enumerate(items):
            when = item.get("when")
            start = item["tMs" if group in ("actions", "controls") else "startMs"]
            parent = None
            if when:
                hits = (e for e in events if matches(when, e, sent.get(e["traceId"])))
                origin = next((e for i, e in enumerate(hits, 1) if i == when["nth"]), None)
                if not origin:
                    continue
                trigger = triggered.pop((group, index), None)
                start += origin["tMs"]
                if (not trigger or trigger["parentSeq"] != origin["seq"]
                        or trigger["tMs"] != origin["tMs"] or trigger["data"]["dueMs"] != start):
                    raise WireError("/lab", "触发依据、次数或延时与工程不符")
                parent = trigger["seq"]
            if start > end:
                continue
            if group == "actions":
                actions.append((start, parent or 0, 0, index, parent, item))
                continue
            if group == "controls":
                controls[index] = start, parent, item
                continue
            for ordinal in range(1, item["count"] + 1):
                t = start + (ordinal - 1) * item["intervalMs"]
                if t > end:
                    break
                if group == "flows":
                    flows.append((t, parent or 0, item["id"], ordinal, item))
                else:
                    inputs[item["id"], ordinal] = (t, parent, item)
    if triggered:
        raise WireError("/lab", "回放含多余或未满足的触发")
    ordered = sorted(flows)
    actual_flows = []
    seq = 0
    actual_origins = Counter()
    for event in events:
        kind, data = event["kind"], event["data"]
        if kind == "LAB_INPUT":
            expected = inputs.pop((data["inputId"], data["ordinal"]), None)
            if (not expected or event["tMs"] != expected[0] or event["parentSeq"] != expected[1]
                    or data["body"] != expected[2]["body"]
                    or any(event[key] != expected[2][key] for key in ("nodeId", "portId"))):
                raise WireError("/lab/inputs", "本层输入、端口或时间与工程不符")
        elif kind in ("SEND", "BLOCKED"):
            if seq >= len(ordered) or event["parentSeq"] != (ordered[seq][1] or None):
                raise WireError("/flows", "业务触发来源不符")
            t, _, key, ordinal, flow = ordered[seq]
            missing = None
            for role in ("source", "target"):
                node = flow[role]
                ports = result["initial"]["nodes"][node]["ports"]
                pid = flow.get(role + "PortId") or next(iter(ports))
                if ports[pid]["ip"] is None:
                    missing = node, pid
                    break
            if (event["tMs"], data["flowId"], data["ordinal"]) != (t, key, ordinal):
                raise WireError("/flows", "发包时刻或原报序号与计划不符")
            if kind == "BLOCKED":
                if missing != (event["nodeId"], event["portId"]) or data.get("patch"):
                    raise WireError("/flows", "缺少地址的接口与阻塞证据不符")
            elif missing:
                raise WireError("/flows", "未配地址的流量不能生成原报")
            else:
                actual_flows.append((t, flow, ordinal))
            seq += 1
        elif kind == "CONTROL":
            index = data["index"]
            if controls.pop(index, None) != (event["tMs"], event["parentSeq"], data["command"]):
                raise WireError("/runtime/controls", "动态操作与实际配置不匹配")
            if data["command"]["kind"] == "port":
                actions.append((event["tMs"], event["parentSeq"] or 0, 1, index, event["seq"], data["command"]))
        elif kind == "LINK":
            actual_origins[event["tMs"], data["linkId"], data["up"], event["parentSeq"]] += 1
    if inputs:
        raise WireError("/lab/inputs", "回放缺少已到期的本层输入")
    if seq != len(ordered):
        raise WireError("/flows", "回放缺少已到期的发包或阻塞证据")
    if controls:
        raise WireError("/runtime/controls", "缺少已到期的动态操作")
    effective = []
    carrier = Carrier(project)
    epochs = Counter()
    state = {link["id"]: link["up"] for link in project["links"]}
    for time, _, _, _, parent, change in sorted(actions):
        key, up = carrier.apply(change)
        if state[key] != up:
            state[key] = up
            epochs[key] += 1
            effective.append(dict(tMs=time, linkId=key, up=up, epoch=epochs[key]))
            if time >= 0:
                actual_origins[time, key, up, parent] -= 1
    if any(actual_origins.values()):
        raise WireError("/actions", "回放通断动作未对应指定的触发条件")
    return actual_flows, effective
