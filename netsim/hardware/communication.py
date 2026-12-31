"""Summarize observed endpoint communication, never configured reachability."""
from netsim.wire.extensions import LAYERS
from netsim.wire.lab import CATALOG


def _endpoint(event):
    return dict(nodeId=event["nodeId"], portId=event["portId"])


def _native(event):
    data = event["data"]
    return "line" if data["medium"] == "bits" else data["medium"]


def _business(source):
    traffic = source["data"].get("traffic") or {}
    kind = traffic.get("kind", "udp")
    if kind == "extension":
        return traffic["protocol"]
    return "icmp" if kind == "echo" else kind


def communication(events, cursor):
    """All indices refer to the original sequence, including filtered views."""
    node, trace = cursor["nodeId"], cursor["traceId"]
    attempts, starts, delivered, highest = {}, {}, {}, {}
    replies, incoming = {}, {}
    relevant = set()

    def confirm(source, target, scope, protocol):
        if (protocol not in CATALOG or node and node not in (source["nodeId"], target["nodeId"])
                or not source["nodeId"] or not target["nodeId"]):
            return
        key = source["nodeId"], source["portId"], target["nodeId"], target["portId"], scope
        layer = CATALOG[protocol]
        existing = highest.get(key)
        if existing and LAYERS.index(existing["layer"]) > LAYERS.index(layer):
            return
        highest[key] = dict(source=_endpoint(source), target=_endpoint(target), scope=scope, layer=layer,
                            protocol=protocol, traceId=target["traceId"], seq=target["seq"], tMs=target["tMs"])

    for event in events:
        kind, data, key, seq = event["kind"], event["data"], event["traceId"], event["seq"]
        if trace is not None and key != trace:
            continue
        if node is None or event["nodeId"] == node:
            relevant.add(key)
        if kind in ("SEND", "LAB_INPUT", "BLOCKED"):
            starts[key] = event
            status = "blocked" if kind == "BLOCKED" else "pending"
            attempts[key] = dict(traceId=key, seq=seq, tMs=event["tMs"], kind=kind,
                                 id=data.get("flowId", data.get("inputId")), ordinal=data["ordinal"],
                                 nodeId=event["nodeId"], portId=event["portId"], status=status,
                                 receiptSeqs=[], returnSeqs=[], dropSeqs=[], handoffSeqs=[])
        if kind == "RX":
            incoming[seq] = data["from"]
        elif kind in ("PROTOCOL", "PROTOCOL_OFF", "EXTENSION") and event["parentSeq"] in incoming:
            incoming[seq] = incoming[event["parentSeq"]]
        elif kind == "RIP_RX" and event["parentSeq"] in incoming:
            confirm(incoming[event["parentSeq"]], event, "routing", "rip")
        elif kind == "ARP" and data["op"] == "reply":
            identity = key, data["targetIp"]
            if data["outcome"] == "sent":
                replies[identity] = event
            elif data["outcome"] == "learned" and identity in replies:
                confirm(replies[identity], event, "resolution", "arp")

        attempt = attempts.get(key)
        if not attempt:
            continue
        start = starts[key]
        if kind == "HANDOFF":
            attempt["handoffSeqs"].append(seq)
        if kind in ("DROP", "WIRE_DROP") or kind == "HANDOFF" and data["phase"] == "drop":
            attempt["dropSeqs"].append(seq)
        if kind == "LOST":
            attempt.update(status="unfinished" if data["reason"] == "observation_end" else "lost", terminalSeq=seq)
        if kind == "ARP" and start["kind"] == "LAB_INPUT":
            body = start["data"]["body"]
            if (body["kind"] == "arp" and data["op"] == "reply" and data["outcome"] == "learned"
                    and _endpoint(start) == _endpoint(event)
                    and any(r["ip"] == body["targetIp"] and r["portId"] == start["portId"]
                            for patch in data.get("patch", []) if patch["path"].endswith("/arp")
                            for r in patch["value"])):
                attempt["status"] = "resolved"
                attempt["receiptSeqs"].append(seq)
        scope = "handoff" if attempt["handoffSeqs"] else "traffic"
        if kind in ("LAB_OUTPUT", "DELIVER"):
            attempt["receiptSeqs"].append(seq)
            if kind == "LAB_OUTPUT":
                attempt["status"] = "received"
                protocol = _native(event)
            else:
                attempt.update(status="delivered", terminalSeq=seq)
                delivered[key] = event
                protocol = _business(start)
            confirm(start, event, scope, protocol)
        if key in delivered and event["nodeId"] == start["nodeId"]:
            returned = kind in ("DNS", "ECHO") and data["phase"] == "returned"
            up = (kind == "EXTENSION" and data["protocol"] == _business(start) and data["action"] == "up"
                  and data["callback"] == "on_receive" and not data.get("opened"))
            if returned or up:
                attempt["returnSeqs"].append(seq)
                confirm(delivered[key], event, scope, _business(start))

    visible = [row for key, row in attempts.items() if key in relevant]
    if cursor["complete"]:
        for item in visible:
            if item["status"] == "pending":
                item["status"] = "unconfirmed"
    return dict(attempts=visible, highest=sorted(highest.values(), key=lambda row: row["seq"]))
