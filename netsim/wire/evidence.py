"""Corroborate captured decisions and exchanges against prior wire observations."""
from dataclasses import dataclass
from ipaddress import IPv4Address

from .common import WireError
from .packets import checksum, ethernet, ethernet_bytes, header, ppp_payload


def _local_rx(event, events):
    """Only synchronous, successful local decode steps may separate RX and delivery."""
    parent = event.parentSeq
    joined = None
    while parent:
        item = events[parent - 1]
        if ((item.traceId, item.nodeId, item.portId, item.tMs)
                != (event.traceId, event.nodeId, event.portId, event.tMs)):
            break
        if item.kind == "RX" or item.kind == "HANDOFF" and item.data.phase == "receive":
            return item, joined
        if item.kind == "REASSEMBLED" and joined is None:
            joined = item
        elif item.kind != "PROTOCOL" or item.data.action in ("drop", "ignore", "wait"):
            break
        parent = item.parentSeq
    return None, None


def check_arp_input(event, result, path, *, from_send):
    """An observed query must match its pending operation, even before replay pairing."""
    data = event.data
    if data.protocol != "arp" or not data.inputs:
        return
    values, events = data.inputs, result.events
    port = result.initial.nodes[event.nodeId].ports.get(event.portId)
    if not port or port.ip != values["local_ip"]:
        raise WireError(path, "ARP 调用的本机地址与端口不符")
    if data.callback == "on_resolve":
        operation = events[event.seq] if event.seq < len(events) else None
        if (not operation or operation.kind != "ARP" or operation.parentSeq != event.seq
                or operation.nodeId != event.nodeId or operation.portId != event.portId
                or operation.traceId != event.traceId or operation.tMs != event.tMs
                or operation.data.op != "request" or operation.data.targetIp != values["target_ip"]
                or operation.data.outcome != ("sent" if data.action == "request" else "skipped")):
            raise WireError(path, "ARP 采集的目标或动作与实际请求不符")
        return
    rx, _ = _local_rx(event, events)
    if rx is not None:
        raw = ethernet(rx, events)
    elif (event.parentSeq is None and not from_send and not result.captureBuiltins
          and "receive" not in result.deviceRoles.get(event.nodeId, {}).get("ethernet", {})
          and not result.protocolRoles.get("ethernet", {}).get("receive")):
        # With no programmable Ethernet decoder a preheat crossing can
        # start at the ARP callback. The sender is outside the visible log.
        return
    else:
        # With a programmable decoder its input still contains the exact
        # received bytes, even when the corresponding TX preceded time zero.
        if from_send or not event.parentSeq:
            raise WireError(path, "业务发起后的 ARP 采集缺少本机接收记录")
        raw = _preheated_frame(event, events, path)
    operation = 1 if data.callback == "on_request" else 2
    if (raw[12:14] != b"\x08\x06" or int.from_bytes(raw[20:22]) != operation
            or raw[6:12] != raw[22:28] or raw[22:28].hex(":") != values["sender_mac"].lower()
            or str(IPv4Address(raw[28:32])) != values["sender_ip"]
            or str(IPv4Address(raw[38:42])) != values["local_ip"]):
        raise WireError(path, "ARP 输入与线上收帧不符")


def _preheated_frame(event, events, path):
    """At zero the first visible event can be a line or Ethernet decode."""
    parent, frame = event.parentSeq, None
    for protocol in ("ethernet", "line"):
        if not parent:
            break
        item = events[parent - 1]
        if item.kind != "PROTOCOL" or item.data.protocol != protocol:
            continue
        if ((item.nodeId, item.portId, item.traceId, item.tMs)
                != (event.nodeId, event.portId, event.traceId, event.tMs)
                or item.data.callback != "on_decode" or item.data.action != "accept" or not item.data.inputs):
            raise WireError(path, "预热的解码与本机接收记录不符")
        raw = item.data.inputs["raw"] if protocol == "ethernet" else item.data.outputs["payload"]
        if frame is not None and frame != raw:
            raise WireError(path, "预热帧的物理层和链路层字节不一致")
        frame, parent = raw, item.parentSeq
    if parent or not frame:
        raise WireError(path, "ARP 采集缺少本机接收记录")
    return ethernet_bytes(bytes.fromhex(frame))


def check_arp_send(event, events, path):
    """An ARP request may go directly to the wire or through the Ethernet role."""
    if not event.parentSeq:
        return
    cause = events[event.parentSeq - 1]
    for protocol in ("line", "ethernet"):
        if (cause.kind == "PROTOCOL" and cause.data.protocol == protocol
                and cause.data.callback == "on_encode" and cause.parentSeq):
            cause = events[cause.parentSeq - 1]
    if (cause.kind != "ARP" or cause.data.op != "request" or cause.data.outcome != "sent"
            or not cause.parentSeq):
        return
    lookup = events[cause.parentSeq - 1]
    if lookup.kind != "PROTOCOL" or lookup.data.callback != "on_resolve" or not lookup.data.inputs:
        return
    if event.kind == "PROTOCOL":
        values = event.data.inputs
        if not values or values["ether_type"] != 0x0806:
            raise WireError(path, "ARP 请求的以太网类型不符")
        body = bytes.fromhex(values["payload"])
    else:
        frame = ethernet_bytes(bytes.fromhex(event.data.frameHex))
        if frame[12:14] != b"\x08\x06":
            raise WireError(path, "ARP 请求没有实际的以太网帧")
        body = frame[14:]
    if (len(body) < 28 or body[:8] != bytes.fromhex("0001080006040001")
            or (event.nodeId, event.portId, event.traceId) != (cause.nodeId, cause.portId, cause.traceId)
            or str(IPv4Address(body[14:18])) != lookup.data.inputs["local_ip"]
            or str(IPv4Address(body[24:28])) != lookup.data.inputs["target_ip"]):
        raise WireError(path, "ARP 采集与实际发出的请求不符")


def check_routes(event, events, path):
    """Check the actual applied RIP output, including a custom, non-shortest route."""
    parent = event.seq
    for index, row in enumerate(event.data.entries):
        if not row.inputs or row.action == "ignore":
            continue
        at = f"{path}/data/entries/{index}"
        applied = events[parent] if parent < len(events) else None
        if (not applied or applied.kind != "ROUTE" or applied.parentSeq != parent
                or applied.data.causeSeq != parent or applied.data.prefix != row.prefix
                or (applied.nodeId, applied.portId, applied.traceId, applied.tMs)
                != (event.nodeId, event.portId, event.traceId, event.tMs)):
            raise WireError(at, "RIP 决策缺少对应的本机路由更新")
        old, new = applied.data.before, applied.data.after
        current = None if old is None else dict(prefix=old.prefix, metric=old.metric, via=old.via,
                                                port=old.portId, direct=old.direct)
        if current != row.inputs["current"]:
            raise WireError(at, "RIP 采集的原路由与实际变更前不符")
        metric = old.metric if row.action == "refresh" and old else row.decisionMetric
        if (not new or new.prefix != row.prefix or new.metric != metric or new.direct
                or new.portId != event.portId or new.via != event.data.neighborIp):
            raise WireError(at, "RIP 决策与实际安装的路由不符")
        parent = applied.seq
    if parent < len(events):
        extra = events[parent]
        if (extra.kind == "ROUTE" and extra.parentSeq == parent
                and (extra.nodeId, extra.traceId, extra.tMs) == (event.nodeId, event.traceId, event.tMs)):
            raise WireError(path, "RIP 路由更新多于实际采用的决策")


class RouteHistory:
    """Keep one row per prefix. Never trust a replacement list as its own proof."""

    def __init__(self, initial):
        self.tables = {key: self._index(node.routes, "/payload/initial/nodes/" + key + "/routes")
                       for key, node in initial.nodes.items()}

    @staticmethod
    def _index(rows, path):
        table = {row.prefix: row for row in rows}
        if len(table) != len(rows):
            raise WireError(path, "路由表补丁或初态含重复前缀")
        return table

    def apply(self, event, path):
        data = event.data
        patches = [p for p in data.patch if p.path.endswith("/routes")]
        if event.kind != "ROUTE":
            if patches:
                raise WireError(path, "修改路由表需要对应的 ROUTE 事件")
            return
        table = self.tables.get(event.nodeId)
        if (table is None or data.causeSeq != event.parentSeq or data.before != table.get(data.prefix)
                or data.after is not None and data.after.prefix != data.prefix):
            raise WireError(path, "路由更新的原因、前缀或旧值与上一步不符")
        if not patches and data.before == data.after:
            return
        if data.after is None:
            table.pop(data.prefix, None)
        else:
            table[data.prefix] = data.after
        if len(patches) != 1 or self._index(patches[0].value, path) != table:
            raise WireError(path, "路由表补丁与当前前缀的变更及其余表项不符")


def check_headers(event, sent, phase, path, *, protocol=1):
    original = event.data.headerIn
    identity = original.src, original.dst, original.protocol, original.ident
    if event.kind == "SPLIT":
        # ICMP errors fit the v1 minimum MTU. Only the request or reply can
        # cause these splits. Direction must match both endpoints and phase.
        expected = (sent.dst, sent.src) if phase in ("reply", "returned") else (sent.src, sent.dst)
        if identity != (*expected, protocol, sent.packetId):
            raise WireError(path, "分片与当前方向及原报不符")
    for item in (event.data.headerIn, *event.data.headersOut):
        fields = header(bytes.fromhex(item.hex), header_only=True)
        if ((item.src, item.dst, item.protocol, item.ident) != identity
                or any(getattr(item, key) != value for key, value in fields.items())):
            raise WireError(path, "路径的 IPv4 首部字段与字节不符")


def check_split(event, path):
    # A program may reorder its outputs. Validate coverage by byte range,
    # preserving a non-zero starting offset and MF on re-fragmentation.
    original = event.data.headerIn
    start = original.offset * 8
    end = start + original.len - 20
    for part in sorted(event.data.headersOut, key=lambda h: h.offset):
        next_byte = start + part.len - 20
        if (part.offset * 8 != start or part.len <= 20 or part.len > event.data.mtu
                or part.df or original.df or part.mf != (original.mf or next_byte < end)
                or (part.mf and next_byte % 8)
                or (part.src, part.dst, part.protocol, part.ident)
                != (original.src, original.dst, original.protocol, original.ident)):
            raise WireError(path, "输出分片的标识、偏移、标志或长度不符")
        start = next_byte
    if start != end:
        raise WireError(path, "输出分片未完整覆盖输入")


@dataclass
class ExchangeState:
    phase: str | None = None
    peer: str | None = None
    previous: int = 0
    payload: bytes | None = None
    pending: int | None = None

    def track_reply(self, event, sent, events, *, protocol=1):
        """A complete local reply requires either a return event or a witnessed rejection."""
        if self.phase != "reply" or event.nodeId != sent.nodeId:
            return
        if event.kind == "RX" and event.data.medium == "ethernet":
            data = bytes.fromhex(events[event.parentSeq - 1].data.frameHex)
            if (len(data) < 46 or data[12:15] != b"\x08\x00\x45" or data[23] != protocol
                    or data[34:36] != (b"\0\0" if protocol == 1 else b"\0\x35")
                    or int.from_bytes(data[20:22]) & 0x3fff
                    or int.from_bytes(data[18:20]) != sent.data.packetId
                    or data[26:30] != IPv4Address(sent.data.dst).packed
                    or data[30:34] != IPv4Address(sent.data.src).packed):
                return
            self.pending = event.seq
        elif event.kind == "REASSEMBLED" and event.data.ident == sent.data.packetId:
            self.pending = event.seq
        elif self.pending and event.parentSeq == self.pending and event.tMs == events[self.pending - 1].tMs:
            if event.kind == "PROTOCOL":
                self.pending = None if event.data.action in ("drop", "ignore") else event.seq
            elif event.kind == "PROTOCOL_OFF":
                self.pending = event.seq
            elif event.kind == "DROP":
                self.pending = None


def received_body(event, events, sent, state, path, *, protocol, size):
    """Rebuild only the bytes actually received, shared by Echo and DNS."""
    rx, joined = _local_rx(event, events)
    if not rx:
        raise WireError(path, "数据报缺少同时刻的本机收帧")
    if rx.kind == "HANDOFF" and rx.data.service == "datagram":
        if (not rx.data.raw or len(rx.data.raw) != size * 2 or rx.parentSeq <= state.previous
                or protocol != 17 or joined):
            raise WireError(path, "交接数据报与本次接收不符")
        return bytes.fromhex(rx.data.raw)
    if event.kind == "REASSEMBLED":
        if joined or state.phase not in ("request", "query", "reply"):
            raise WireError(path, "接收重组缺少对应的请求或应答")
        joined = event
    reply = state.phase == "reply"
    src, dst = (sent.dst, sent.src) if reply else (sent.src, sent.dst)
    receipts = {rx.seq}
    if joined:
        receipts.update(joined.data.relatedSeq)
    parts = {}
    for seq in sorted(receipts):
        item = events[seq - 1]
        handoff = item.kind == "HANDOFF" and item.data.phase == "receive" and item.data.service == "network"
        if (item.kind != "RX" and not handoff or item.nodeId != event.nodeId or item.portId != event.portId
                or item.traceId != event.traceId or item.seq > rx.seq or not item.parentSeq
                or item.parentSeq <= state.previous):
            raise WireError(path, "收帧与本次传输方向不符")
        if handoff:
            packet = bytes.fromhex(item.data.raw)
        elif item.data.medium == "ppp":
            packet = ppp_payload(bytes.fromhex(events[item.parentSeq - 1].data.frameHex))
        else:
            frame = ethernet(item, events)
            if frame[12:14] != b"\x08\x00":
                raise WireError(path, "收帧不是 IPv4 数据报")
            packet = frame[14:]
        h = header(packet)
        if (h["protocol"] != protocol or h["ident"] != sent.packetId
                or (h["src"], h["dst"]) != (src, dst)):
            raise WireError(path, "接收报文与原报的地址、方向或编号不符")
        chunk = packet[20:h["len"]]
        offset = h["offset"] * 8
        piece = (chunk, h["mf"])
        if offset in parts and parts[offset] != piece:
            raise WireError(path, "接收分片在同一偏移上内容冲突")
        parts[offset] = piece

    ranges, body = [], bytearray()
    for start, (chunk, more) in sorted(parts.items()):
        if start != len(body) or more != (start + len(chunk) < size):
            raise WireError(path, "接收分片不连续或末片标志不符")
        body.extend(chunk)
        ranges.append([start, len(body)])
    if ((len(parts) > 1) != (joined is not None) or joined and (
            joined.data.ident != sent.packetId or joined.data.ranges != ranges
            or joined.data.payloadBytes != len(body))):
        raise WireError(path, "重组范围与实际收片不符")
    if len(body) != size:
        raise WireError(path, "重组后的数据报长度与业务不符")
    return bytes(body)


def check_echo_body(event, events, sent, state, path):
    reply = state.phase == "reply"
    body = received_body(event, events, sent, state, path, protocol=1, size=sent.ipBytes - 20)
    if (len(body) != sent.ipBytes - 20 or body[0] != (0 if reply else 8) or body[1] or checksum(bytes(body))
            or int.from_bytes(body[4:6]) != sent.packetId
            or int.from_bytes(body[6:8]) != sent.packetId):
        raise WireError(path, "回显报文类型、长度、校验或标识不符")
    if reply and state.payload != body[8:]:
        raise WireError(path, "回显应答载荷与去程不一致")
    if event.kind == "ECHO":
        state.payload = bytes(body[8:])


def check_echo(event, sent, terminal, state, events, path):
    """Require local, same-time causes as well as a legal phase sequence."""
    data = event.data
    if not sent or not sent.data.traffic or sent.data.traffic["kind"] != "echo":
        raise WireError(path, "回显事件没有对应的回显业务")
    if (data.identifier != sent.data.packetId or data.sequence != sent.data.packetId
            or data.payloadBytes != sent.data.ipBytes - 28 or data.patch):
        raise WireError(path, "回显事件与请求的标识或载荷长度不符")
    expected = {None: "request", "request": "received", "received":
                "reply" if sent.data.traffic["reply"] else "ignored", "reply": "returned"}
    if expected.get(state.phase) != data.phase or event.nodeId is None:
        raise WireError(path, "回显阶段重复、错序或与应答配置不符")
    if data.phase == "received":
        state.peer = event.nodeId
        if state.peer == sent.nodeId:
            raise WireError(path, "回显接收与发起主机相同")
    if data.phase in ("request", "received"):
        if terminal is not None:
            raise WireError(path, "去程已结束，不能重新发送或接收请求")
    elif not terminal or terminal.kind != "DELIVER" or terminal.nodeId != state.peer:
        raise WireError(path, "回显应答缺少去程交付")
    owner = sent.nodeId if data.phase in ("request", "returned") else state.peer
    if event.nodeId != owner:
        raise WireError(path, "回显事件所在主机不符")
    if data.phase in ("received", "returned"):
        check_echo_body(event, events, sent.data, state, path)
        if data.phase == "returned":
            state.pending = None
    else:
        parent = sent if data.phase == "request" else terminal
        if (event.parentSeq, event.tMs, event.portId) != (parent.seq, parent.tMs, parent.portId):
            raise WireError(path, "回显缺少对应的发起或交付记录")
    state.phase, state.previous = data.phase, event.seq
