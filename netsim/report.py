"""Offline observation of v1 results. Never instantiate policies or rerun a project."""
from copy import deepcopy
import csv
from io import StringIO
from itertools import zip_longest
from ipaddress import IPv4Address, IPv4Network

from netsim.hardware.observe import verify_project
from netsim.wire import WireError, validate_message

_COLUMNS = ("traceId", "flowId", "ordinal", "sentMs", "doneMs", "status", "reason", "fragments", "path")


def _payload(message):
    validate_message(message)
    if message["type"] != "run.completed":
        raise WireError(None, "仅支持完整的 run.completed 信封")
    return message["payload"]


def _window(start, seq, state):
    return dict(startMs=start, startSeq=seq, up=state["up"], epoch=state["epoch"],
                sent=0, delivered=0, lost=0, pending=0,
                firstDeliveryMs=None, firstRouteSeq=None, routeDelayMs=None)


def _active(route):
    if route is None or route["metric"] >= 16:
        return None
    return route["via"], route["portId"]


def _loss(event, events):
    """Keep the observed failure time distinct from end-of-run accounting."""
    cause = None
    if event["parentSeq"] is not None:
        parent = events[event["parentSeq"] - 1]
        if (parent["kind"] in ("DROP", "WIRE_DROP") and parent["traceId"] == event["traceId"]
                and parent["data"]["reason"] == event["data"]["reason"]):
            cause = {key: parent[key] for key in ("seq", "tMs", "kind", "nodeId", "portId")}
    return dict(traceId=event["traceId"], seq=event["seq"], doneMs=event["tMs"],
                reason=event["data"]["reason"], cause=cause)


def _fragment_rx(event, events, initial, sent):
    """Observe destination Ethernet bytes. RX alone says nothing about acceptance."""
    if event["data"]["medium"] != "ethernet":
        return None
    port = initial["nodes"][event["nodeId"]]["ports"][event["portId"]]
    if port["ip"] != sent["dst"]:
        return None
    # Transport validation has already paired this RX to its one real TX.
    frame = events[event["parentSeq"] - 1]["data"]["frameHex"]
    if len(frame) < 68 or frame[24:30] != "080045":
        return None
    header = bytes.fromhex(frame[28:68])
    size = int.from_bytes(header[2:4])
    ident = int.from_bytes(header[4:6])
    flags = int.from_bytes(header[6:8])
    offset, more = flags & 0x1fff, bool(flags & 0x2000)
    start, stop = offset * 8, offset * 8 + size - 20
    protocol = sent.get("protocol", 1 if (sent.get("traffic") or {}).get("kind") == "echo" else 17)
    if (header[9] != protocol or ident != sent["packetId"] or not (offset or more)
            or header[12:16] != IPv4Address(sent["src"]).packed
            or header[16:] != IPv4Address(sent["dst"]).packed
            or size <= 20 or 14 + size > len(frame) // 2 or stop > sent["ipBytes"] - 20):
        return None
    return dict(seq=event["seq"], txSeq=event["parentSeq"], tMs=event["tMs"],
                nodeId=event["nodeId"], offset=offset, mf=more, range=[start, stop])


def _unseen(group):
    cursor, gaps = 0, []
    for start, stop in sorted(item["range"] for item in group["receipts"]):
        if start > cursor:
            gaps.append([cursor, start])
        cursor = max(cursor, stop)
    if cursor < group["payloadBytes"]:
        gaps.append([cursor, group["payloadBytes"]])
    return gaps


def report(message, *, project=None, seq=None, link_id=None, route=None):
    """Aggregate only the visible prefix. Group outcomes by injection, not arrival."""
    result = _payload(message)
    if project is not None:
        verify_project(project, result)
    return aggregate(message["runId"], result, seq=seq, link_id=link_id, route=route)


def aggregate(run_id, result, *, seq=None, link_id=None, route=None, separate_cutoff=False):
    """Project a validated replay. Keep the original v1 accounting for CLI consumers."""
    events, initial = result["events"], result["initial"]
    if seq is None:
        seq = len(events)
    if type(seq) is not int or not 0 <= seq <= len(events):
        raise WireError(None, f"游标须为 0 到 {len(events)} 之间的整数")
    windows, routes = [], []
    if link_id is not None:
        if link_id not in initial["links"]:
            raise WireError(None, "指定链路不存在")
        windows.append(_window(0, 0, initial["links"][link_id]))
    if route is not None:
        node, prefix = route
        if node not in initial["nodes"]:
            raise WireError(None, "指定路由设备不存在")
        try:
            if str(IPv4Network(prefix)) != prefix:
                raise ValueError
        except ValueError:
            raise WireError(None, "路由前缀需要 IPv4 网络号和前缀长度") from None
        for row in initial["nodes"][node]["routes"]:
            if row["prefix"] == prefix:
                routes.append(dict(seq=0, tMs=0, after=deepcopy(row), reason="initial"))

    packets, sent_in, flying = {}, {}, {}
    epochs = {key: state["epoch"] for key, state in initial["links"].items()}
    paths = {item["traceId"]: item["path"] for item in result["metrics"]["packets"]}
    splits, joins, losses = [], [], []
    sends, arrivals, echoes, queries, origins = {}, {}, {}, {}, {}
    for event in events[:seq]:
        kind, data, key = event["kind"], event["data"], event["traceId"]
        now, number = event["tMs"], event["seq"]
        if kind == "LINK":
            epochs[data["linkId"]] = data["epoch"]
            if data["linkId"] == link_id:
                windows.append(_window(now, number, data))
        elif kind == "ROUTE" and route and event["nodeId"] == node and data["prefix"] == prefix:
            routes.append(dict(seq=number, tMs=now, after=deepcopy(data["after"]), reason=data["reason"]))
            if (len(windows) > 1 and windows[-1]["firstRouteSeq"] is None
                    and _active(data["after"]) is not None and _active(data["before"]) != _active(data["after"])):
                windows[-1].update(firstRouteSeq=number, routeDelayMs=now - windows[-1]["startMs"])
        elif kind == "TX":
            flying[data["frameId"]] = (number, data["linkId"], data["epoch"])
        elif kind in ("RX", "WIRE_DROP"):
            flying.pop(data["frameId"], None)
            returning = key in origins and event["nodeId"] == origins[key]
            if kind == "RX" and key in sends and arrivals:
                sent = sends[key]
                # A conversation can carry several actual IP datagrams in both
                # directions. Never infer an IP length from the business count.
                ident = sent["packetId"]
                if sent["ipBytes"] is None and event["parentSeq"] and data["medium"] == "ethernet":
                    frame = events[event["parentSeq"] - 1]["data"].get("frameHex", "")
                    if len(frame) >= 68 and frame[24:30] == "080045":
                        ident = int(frame[36:40], 16)
                group = arrivals.get((key, returning, ident))
                if group is None:
                    continue
                if returning:
                    sent = dict(sent, src=sent["dst"], dst=sent["src"])
                sent = dict(sent, ipBytes=group["payloadBytes"] + 20, packetId=ident)
                if "protocol" in group:
                    sent["protocol"] = group["protocol"]
                receipt = _fragment_rx(event, events, initial, sent)
                if receipt is not None:
                    group["receipts"].append(receipt)
        elif kind == "SEND":
            sends[key] = data
            if data["ipBytes"] is None:
                origins[key] = event["nodeId"]
            if (data.get("traffic") or {}).get("kind") == "echo":
                origins[key] = event["nodeId"]
                echoes[key] = dict(traceId=key, flowId=data["flowId"], ordinal=data["ordinal"],
                                   sentMs=now, phase="pending", rttMs=None, events=[])
            if (data.get("traffic") or {}).get("kind") == "dns":
                origins[key] = event["nodeId"]
                queries[key] = dict(traceId=key, flowId=data["flowId"], ordinal=data["ordinal"],
                                    sentMs=now, name=data["traffic"]["name"], txid=data["packetId"],
                                    phase="pending", address=None, rttMs=None, events=[])
            packets[key] = dict(traceId=key, flowId=data["flowId"], ordinal=data["ordinal"],
                                sentMs=now, doneMs=None, status="pending", reason=None, fragments=0, path=[])
            if windows:
                sent_in[key] = windows[-1]
                windows[-1]["sent"] += 1
                windows[-1]["pending"] += 1
        elif (key in queries and kind == "PROTOCOL" and data["protocol"] == "dns"
              and data["callback"] == "on_response" and data["action"] == "ignore"):
            # The response arrived, but this client declined to accept it.
            # Keep the query delivery and withhold a successful address/RTT.
            queries[key].update(phase="client_ignored", clientDecisionSeq=number)
        elif kind in ("ECHO", "DNS"):
            probe = (echoes if kind == "ECHO" else queries)[key]
            probe["phase"] = data["phase"]
            probe["events"].append(number)
            if data["phase"] == "returned":
                probe["rttMs"] = now - probe["sentMs"]
                if kind == "DNS":
                    probe["address"] = data["address"]
        elif kind == "SPLIT":
            packets[key]["fragments"] += len(data["headersOut"])
            returning = key in origins and data["headerIn"]["dst"] == sends[key]["src"]
            direction = dict(direction="reply" if returning else "request") if key in origins else {}
            header = data["headerIn"]
            ident = sends[key]["packetId"]
            size = (sends[key]["ipBytes"] or header["len"]) - 20
            if sends[key]["ipBytes"] is None:
                ident = header["ident"]
                direction["protocol"] = header["protocol"]
            if returning and key in queries and sends[key]["traffic"]["answerIp"] is not None:
                size += 16
            arrivals.setdefault((key, returning, ident), dict(traceId=key, ident=ident, **direction,
                                                               payloadBytes=size, receipts=[]))
            splits.append(dict(seq=number, tMs=now, traceId=key, nodeId=event["nodeId"], **direction,
                               egress=data["egress"], mtu=data["mtu"],
                               headers=[{k: h[k] for k in ("len", "offset", "mf", "ident")}
                                        for h in data["headersOut"]]))
        elif kind == "REASSEMBLED":
            direction = {}
            if key in origins:
                direction["direction"] = "reply" if event["nodeId"] == origins[key] else "request"
            joins.append(dict(seq=number, tMs=now, traceId=key, nodeId=event["nodeId"],
                              **direction,
                              parentSeq=event["parentSeq"], relatedSeq=list(data.get("relatedSeq", [])),
                              payloadBytes=data["payloadBytes"]))
        elif kind in ("DELIVER", "LOST"):
            status = "delivered" if kind == "DELIVER" else "lost"
            if kind == "LOST":
                if separate_cutoff and data["reason"] == "observation_end":
                    status = "unfinished"
                else:
                    losses.append(_loss(event, events))
                if key in echoes:
                    echoes[key]["phase"] = status
                if key in queries:
                    queries[key]["phase"] = status
            packets[key].update(doneMs=now, status=status, reason=data.get("reason"), path=list(paths[key]))
            if windows:
                window = sent_in[key]
                window["pending"] -= 1
                window[status] = window.get(status, 0) + 1
                if kind == "DELIVER" and window["firstDeliveryMs"] is None:
                    window["firstDeliveryMs"] = now

    for group in arrivals.values():
        group["unseenRanges"] = _unseen(group)
    rows = list(packets.values())
    counts = {status: sum(row["status"] == status for row in rows)
              for status in ("delivered", "lost", "pending")}
    if separate_cutoff:
        counts["unfinished"] = sum(row["status"] == "unfinished" for row in rows)
        for window in windows:
            window.setdefault("unfinished", 0)
    metrics = dict(sent=len(rows), **counts, fragments=sum(row["fragments"] for row in rows), packets=rows)
    # LINK invalidates old visual copies immediately. Their scheduled
    # WIRE_DROP remains in the log even if the cable is already back up.
    visible = [number for number, cable, epoch in flying.values() if epochs[cable] == epoch]
    return dict(build=result["build"], runId=run_id, seq=seq,
                **({"echoes": list(echoes.values())} if echoes else {}),
                **({"dns": list(queries.values())} if queries else {}),
                tMs=events[seq - 1]["tMs"] if seq else 0, metrics=metrics,
                inFlightTxSeq=visible, splits=splits, reassembled=joins, losses=losses,
                fragmentRx=list(arrivals.values()), linkId=link_id, windows=windows, routes=routes)


def _cell(value):
    if isinstance(value, list):
        return " -> ".join(value)
    if isinstance(value, str) and (value.lstrip().startswith(("=", "+", "-", "@"))
                                   or value.startswith(("\t", "\r", "\n"))):
        # Editable explanations and imported IDs must remain text in Excel.
        return "'" + value
    return value


def packet_csv(summary):
    """UTF-8 CSV with one row per original, blank fields until observed."""
    buffer = StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(_COLUMNS)
    for packet in summary["metrics"]["packets"]:
        writer.writerow([_cell(packet[key]) for key in _COLUMNS])
    return buffer.getvalue().encode("utf-8")


def _difference(a, b, path):
    if type(a) is type(b) and isinstance(a, dict):
        for field in sorted(a.keys() | b.keys()):
            key = f"{path}/{field}"
            if field not in a or field not in b:
                return key
            if (diff := _difference(a[field], b[field], key)) is not None:
                return diff
    elif type(a) is type(b) and isinstance(a, list):
        for i, (x, y) in enumerate(zip(a, b)):
            if (diff := _difference(x, y, f"{path}/{i}")) is not None:
                return diff
        if len(a) != len(b):
            return f"{path}/{min(len(a), len(b))}"
    elif type(a) is not type(b) or a != b:
        return path
    return None


def compare(first, second):
    """Report the first observable discrepancy, ignoring envelope run IDs."""
    a, b = _payload(first), _payload(second)
    diff = _difference(a["initial"], b["initial"], "/initial")
    seq = None
    if diff is None:
        for i, (left, right) in enumerate(zip_longest(a["events"], b["events"])):
            if left != right:
                diff = _difference(left, right, f"/events/{i}")
                seq = i + 1
                break
    if diff is None:
        for key in ("metrics", "endMs", "build", "warnings"):
            if (diff := _difference(a[key], b[key], "/" + key)) is not None:
                break
    if diff is None:
        diff = _difference(a.get("protocolRoles", {}), b.get("protocolRoles", {}), "/protocolRoles")
    if diff is None:
        diff = _difference(a.get("deviceRoles", {}), b.get("deviceRoles", {}), "/deviceRoles")
    if diff is None:
        diff = _difference(a.get("captureBuiltins", False), b.get("captureBuiltins", False), "/captureBuiltins")

    def index(payload):
        return {(p["flowId"], p["ordinal"]): p for p in payload["metrics"]["packets"]}

    left, right = index(a), index(b)
    changed = []
    for key in sorted(left.keys() | right.keys()):
        x, y = left.get(key), right.get(key)
        if x is None or y is None or any(x[k] != y[k] for k in _COLUMNS[3:]):
            changed.append(dict(flowId=key[0], ordinal=key[1], before=x, after=y))
    return dict(equal=diff is None, firstSeq=seq, path=diff, changedPackets=changed)
