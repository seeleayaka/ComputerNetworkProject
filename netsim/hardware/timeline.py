"""Project verified event prefixes into evidence, without a protocol interpreter."""
from collections import defaultdict, deque

from netsim.wire import WireError

from .observe import state_at

COUNTED = ("LAB_INPUT", "LAB_OUTPUT", "SEND", "BLOCKED", "DELIVER", "LOST", "TX", "RX", "WIRE_DROP",
           "DROP", "TRIGGER", "CONTROL", "LINK", "SPLIT", "REASSEMBLED", "PROTOCOL_OFF")


def at_cursor(message, seq, node, trace):
    result = message["payload"]
    events = result["events"]
    if seq is not None and (type(seq) is not int or not 0 <= seq <= len(events)):
        raise WireError("/seq", f"游标须为 0 到 {len(events)} 之间的整数")
    if node is not None and (not isinstance(node, str) or node not in result["initial"]["nodes"]):
        raise WireError("/nodeId", "请选择本轮的设备")
    if trace is not None and (not isinstance(trace, str) or not trace):
        raise WireError("/traceId", "追踪标识应为非空字符串")
    visible = events if seq is None else events[:seq]
    time = result["endMs"] if seq is None else visible[-1]["tMs"] if visible else 0
    # A quiet tail is still part of the observation window.
    complete = seq is None or (seq > 0 and seq == len(events) and time == result["endMs"])
    cursor = dict(runId=message["runId"], build=result["build"], seq=len(visible), tMs=time,
                  complete=complete, nodeId=node, traceId=trace)
    selected = [e for e in visible if (node is None or node == e["nodeId"])
                and (trace is None or trace == e["traceId"])]
    return cursor, visible, selected, state_at(result["initial"], visible)


def active_controls(events):
    """Separate ongoing simulated stops from bindings and effective carrier state."""
    stops = {}
    for event in events:
        if event["kind"] != "CONTROL":
            continue
        command = event["data"]["command"]
        kind = command["kind"]
        if kind == "arpClear":
            continue
        identity = kind, command["nodeId"], command.get("protocol", command.get("portId"))
        if command.get("enabled", command.get("up")):
            stops.pop(identity, None)
        else:
            stops[identity] = dict(seq=event["seq"], tMs=event["tMs"], command=dict(command))
    return sorted(stops.values(), key=lambda row: row["seq"])


def evidence(events):
    kinds = defaultdict(list)
    traces = defaultdict(list)
    reasons = defaultdict(list)
    fragments, unfinished = 0, []
    for event in events:
        kind, seq, data = event["kind"], event["seq"], event["data"]
        kinds[kind].append(seq)
        traces[event["traceId"]].append(seq)
        if kind == "SPLIT":
            fragments += len(data["headersOut"])
        if kind in ("DROP", "LOST", "WIRE_DROP", "BLOCKED") or kind == "HANDOFF" and data["phase"] == "drop":
            reasons[kind, data["reason"]].append(seq)
        if kind == "LOST" and data["reason"] == "observation_end":
            unfinished.append(seq)
    counts = dict.fromkeys(COUNTED, 0)
    counts.update({k: len(seqs) for k, seqs in kinds.items()})
    totals = dict(sent=counts["SEND"], delivered=counts["DELIVER"], blocked=counts["BLOCKED"],
                  fragments=fragments, unfinished=len(unfinished), lost=counts["LOST"] - len(unfinished),
                  nativeOutputs=counts["LAB_OUTPUT"], wireDrops=counts["WIRE_DROP"])
    return dict(counts=counts, totals=totals, evidence=dict(
        kinds=dict(kinds), traces=dict(traces), unfinished=unfinished,
        reasons=[dict(kind=k, reason=r, seqs=seqs) for (k, r), seqs in reasons.items()]))


def _faults(project, events, complete):
    hits = defaultdict(list)
    owners = {}
    for event in events:
        data = event["data"]
        if event["kind"] == "SEND":
            owners[event["traceId"]] = data["flowId"]
        if event["kind"] in ("WIRE_DROP", "HANDOFF") and data.get("reason") in (
                "injected", "tcp_first_ack", "tcp_first_data"):
            hits[data["reason"], owners.get(event["traceId"])].append(event["seq"])
    items = []
    if drop := project["settings"].get("dropOnce"):
        items.append(("fragment", "injected", drop))
    for flow in project["flows"]:
        if fault := (flow.get("traffic") or {}).get("fault"):
            items.append(("tcp", "tcp_" + fault, dict(flowId=flow["id"], fault=fault)))
    for kind, reason, selector in items:
        seqs = hits[reason, selector["flowId"]]
        status = "applied" if seqs else "notTriggered" if complete else "waiting"
        yield dict(group="faults", kind=kind, selector=selector, status=status, seqs=seqs)


def _index(events):
    triggers, inputs, links, effects = {}, defaultdict(list), defaultdict(deque), defaultdict(list)
    active = {}
    departures = {}
    for e in events:
        data, kind, seq = e["data"], e["kind"], e["seq"]
        if kind == "TRIGGER":
            triggers[data["group"], data["index"]] = e
        elif kind == "LAB_INPUT":
            inputs["inputs", data["inputId"]].append(seq)
        elif kind in ("SEND", "BLOCKED"):
            inputs["flows", data["flowId"]].append(seq)
        elif kind == "CONTROL":
            inputs["controls", data["index"]].append(seq)
            cmd = data["command"]
            if cmd["kind"] == "direction":
                key = cmd["linkId"], cmd["nodeId"], cmd["portId"]
                if cmd["up"]:
                    active.pop(key, None)
                else:
                    active[key] = seq
            if cmd["kind"] == "arpClear":
                active[e["traceId"]] = seq
        elif kind == "LINK":
            links[e["tMs"], data["linkId"], data["up"], e["parentSeq"]].append(seq)
            if e["parentSeq"]:
                effects[e["parentSeq"]].append(seq)
        elif kind == "PROTOCOL_OFF" and data.get("controlSeq"):
            effects[data["controlSeq"]].append(seq)
        elif kind == "TX":
            if control := active.get((data["linkId"], e["nodeId"], e["portId"])):
                departures[seq] = control
        elif kind == "WIRE_DROP" and data["reason"] == "direction_down":
            effects[departures[e["parentSeq"]]].append(seq)
        elif kind == "ARP" and data["outcome"] == "manual":
            effects[active[e["traceId"]]].append(seq)
    return triggers, inputs, links, effects


def actions(project, events, cursor):
    """Planned, matched, executed and observed effects are separate facts."""
    if project is None:
        return []
    triggers, inputs, links, effects = _index(events)
    complete = cursor["complete"]
    lab = project.get("lab") or {}
    groups = {"inputs": lab.get("inputs", []), "flows": project["flows"], "actions": project["actions"],
              "controls": (project.get("runtime") or {}).get("controls", [])}
    reports = []
    for group, items in groups.items():
        for i, item in enumerate(items):
            trigger = triggers.get((group, i))
            due = item.get("tMs", item.get("startMs"))
            parent = None
            if item.get("when"):
                due = trigger["data"]["dueMs"] if trigger else None
                parent = trigger["seq"] if trigger else None
            if group == "actions":
                changes = links[due, item["linkId"], item["up"], parent]
                seqs = [changes.popleft()] if changes else []
            else:
                seqs = inputs[group, item.get("id", i)]
            if due is None:
                status = "notTriggered" if complete else "waiting"
            elif due < 0:
                status = "preheat"
            elif lab and due > lab["endMs"]:
                status = "outsideWindow"
            elif seqs:
                if events[seqs[0] - 1]["kind"] == "BLOCKED":
                    status = "blocked"
                elif len(seqs) < item.get("count", 1):
                    status = "partial"
                else:
                    status = "applied"
            elif complete or due < cursor["tMs"]:
                status = "unchanged"
            else:
                status = "matched" if parent else "scheduled"
            reports.append(dict(group=group, index=i, status=status, dueMs=due, triggerSeq=parent,
                                causeSeq=trigger["parentSeq"] if trigger else None, seqs=seqs,
                                effects=[s for seq in seqs for s in effects.get(seq, [])]))
    reports.extend(_faults(project, events, complete))
    return reports
