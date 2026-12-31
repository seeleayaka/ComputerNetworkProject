"""Causal, append-only v1 recording shared by ports, stacks and the scheduler."""
from dataclasses import asdict, dataclass, replace
import json

from netsim.wire import LIMITS, WireError


@dataclass(frozen=True, slots=True)
class Trace:
    key: str
    parent: int | None = None
    path: tuple[str, ...] = ()
    first: bool = True
    control: bool = False
    warm_frame: bool = False
    split: int | None = None
    returning: bool = False
    # An immutable signal lives for exactly one hop, including queued frames.
    levels: bytes | None = None


def _arrival(kind, data):
    return kind == "RX" or kind == "HANDOFF" and data["phase"] == "receive"


def _port_state(port):
    data = asdict(port)
    del data["id"]
    return data


def _initial(ports, links):
    return {
        "nodes": {
            node: {"ports": {name: _port_state(port) for name, port in items.items()},
                   "arp": [], "fdb": [], "routes": [], "reassembly": []}
            for node, items in ports.items()
        },
        "links": {link["id"]: {"up": link["up"], "epoch": 0} for link in links},
    }


class Replay:
    """Keep original-packet outcomes separate from individual wire copies."""

    def __init__(self, clock, project, ports):
        self.clock = clock
        self.initial = _initial(ports, project["links"])
        self.events = []
        self.packets = {}
        self._targets = {flow["id"]: flow["target"] for flow in project["flows"]}
        self._sources = {flow["id"]: flow["source"] for flow in project["flows"]}
        self._reply_splits = set()
        self._first_arrived = set()
        self._pieces = {}
        self._causes = {}
        self._cause_priority = {}
        self._size = 0
        self._serial = 0
        self.crossings = 0
        self.on_event = None
        self.hard_stop = bool(project.get("lab"))

    def control(self):
        self._serial += 1
        return Trace(f"control-{self._serial}", control=True)

    def record(self, kind, node, port, data, trace):
        now = self.clock.now_ms
        if now < 0:
            # Only replacement patches survive preheating. No negative seq or
            # dangling parent can leak into the visible timeline.
            for change in data.get("patch", ()):
                *keys, field = change["path"].split("/")[1:]
                target = self.initial
                for key in keys:
                    target = target[key]
                target[field] = change["value"]
            return replace(trace, warm_frame=kind == "TX")
        if trace.warm_frame and kind == "RX":
            # A v1 RX must have a visible TX. Deliver this preheated input at
            # its true time without inventing a transmission at time zero.
            self.crossings += 1
            return replace(trace, warm_frame=False)
        if len(self.events) >= LIMITS["maxEvents"]:
            raise WireError(None, f"回放事件数量超过上限 {LIMITS['maxEvents']}，请缩短观察窗口或减少输入", "LIMIT")
        seq = len(self.events) + 1
        if kind == "REASSEMBLED":
            # Stacks only see an opaque trace. Resolve sibling receipts here
            # without giving the stack access to replay sequence numbers.
            receipts = self._pieces.get((trace.key, node), ())
            data["relatedSeq"] = [number for number in receipts if number != trace.parent]
        event = {"seq": seq, "tMs": now, "kind": kind, "nodeId": node, "portId": port,
                 "traceId": trace.key, "parentSeq": trace.parent, "data": data}
        self._size += len(json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode())
        if self._size > LIMITS["maxResultBytes"]:
            raise WireError(None, "回放结果超过大小限制 16 MiB，请缩短窗口、减少报文或调整采集", "LIMIT")
        self.events.append(event)
        if self.on_event is not None:
            self.on_event(event)
        if kind == "SEND":
            trace = replace(trace, path=(node,))
            self.packets[trace.key] = dict(
                traceId=trace.key, flowId=data["flowId"], ordinal=data["ordinal"],
                sentMs=now, doneMs=None, status="pending", reason=None, fragments=0, path=[node],
            )
        if kind == "SPLIT":
            trace = replace(trace, split=seq)
        if kind in ("ECHO", "DNS") and data["phase"] == "reply":
            trace = replace(trace, control=True, returning=True, split=None)
        elif kind in ("ICMP", "RIP_TX", "RIP_RX") or (kind == "ARP" and data["outcome"] == "sent"):
            trace = replace(trace, control=True, returning=False, split=None)
        if _arrival(kind, data) and not trace.control:
            trace = replace(trace, path=trace.path + (node,))
        if trace.key in self.packets:
            self._observe(event, trace)
        elif kind in ("DELIVER", "SPLIT"):
            raise ValueError("交付或分片缺少原报归属")
        return replace(trace, parent=seq, warm_frame=False)

    def _observe(self, event, trace):
        kind, data, node = event["kind"], event["data"], event["nodeId"]
        packet = self.packets[trace.key]
        if kind == "SPLIT":
            packet["fragments"] += len(data["headersOut"])
            if trace.returning:
                self._reply_splits.add(trace.key)
        if _arrival(kind, data) and (
            (packet["fragments"] and not trace.control and node == self._targets[packet["flowId"]])
            or (trace.returning and trace.key in self._reply_splits and node == self._sources[packet["flowId"]])
        ):
            self._pieces.setdefault((trace.key, node), []).append(event["seq"])
        if kind == "DELIVER":
            if node != self._targets[packet["flowId"]] or packet["status"] != "pending":
                raise ValueError("交付主机不符或重复交付")
            packet.update(status="delivered", doneMs=event["tMs"], reason=None)
        if kind == "LOST":
            packet.update(status="lost", doneMs=event["tMs"], reason=data["reason"])
        # A flood observer, ARP reply or returning ICMP must never become the
        # data path. A reassembly may complete on a non-first fragment.
        if trace.first and not trace.control and trace.key not in self._first_arrived:
            if (_arrival(kind, data) or kind == "DELIVER") and node == self._targets[packet["flowId"]]:
                self._first_arrived.add(trace.key)
                packet["path"] = list(trace.path)
            elif kind in ("FORWARD", "SPLIT", "SWITCH") and len(trace.path) >= len(packet["path"]):
                packet["path"] = list(trace.path)
        # A late copy discarded on a side branch must not replace an actual
        # data failure, such as the origin's ARP or reassembly timeout.
        priority = 0
        if kind in ("DROP", "WIRE_DROP"):
            priority = 1 if trace.control or data["reason"] in ("mac_filter", "duplicate") else 2
            # A flooded copy can fail its line or link decoder before MAC
            # filtering. Do not let this bystander override a witnessed
            # failure on the data branch that actually reached the target.
            if (kind == "DROP" and priority == 2 and node == self._targets[packet["flowId"]]
                    and trace.path and trace.path[-1] == node):
                priority = 3
            if data["reason"] in ("arp_timeout", "reassembly_timeout"):
                priority = 4
        if priority >= self._cause_priority.get(trace.key, 0):
            self._cause_priority[trace.key] = priority
            # A router may drop the incoming datagram before FORWARD, then
            # return ICMP. Keep the causal data path until loss is confirmed.
            # An injected wire loss has no receive hop to append.
            dropped_path = trace.path if priority >= 2 and trace.first and not trace.control else ()
            self._causes[trace.key] = event, dropped_path

    def finish(self, build, warnings):
        for key, packet in self.packets.items():
            if packet["status"] == "pending":
                cause, dropped_path = self._causes[key]
                if dropped_path and key not in self._first_arrived:
                    packet["path"] = list(dropped_path)
                reason = cause["data"].get("reason") if cause["kind"] in ("WIRE_DROP", "DROP") else None
                self.record("LOST", cause["nodeId"], cause["portId"],
                            {"reason": reason or ("observation_end" if self.hard_stop else "no_delivery")}, Trace(key, cause["seq"]))
        if self.crossings:
            warnings.append(f"有 {self.crossings} 帧在预热期发出并在零点后到达，仅展示接收后的协议处理")
        packets = list(self.packets.values())
        delivered = sum(p["status"] == "delivered" for p in packets)
        metrics = dict(sent=len(packets), delivered=delivered, lost=len(packets) - delivered,
                       pending=0, fragments=sum(p["fragments"] for p in packets), packets=packets)
        return dict(initial=self.initial, events=self.events, metrics=metrics,
                    endMs=self.clock.now_ms, build=build, warnings=warnings)
