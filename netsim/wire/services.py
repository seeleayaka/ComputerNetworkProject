"""Check the recorded device, UDP datagram and service boundaries without executing code."""
from ipaddress import IPv4Address
from struct import pack, unpack_from

from .common import WireError
from .evidence import ExchangeState, received_body
from .packets import checksum


def _datagram(raw, src, dst):
    """Interpret the teaching stack's UDP format, including its required checksum."""
    if not 8 <= len(raw) <= 65535:
        return None
    sport, dport, size, check = unpack_from("!HHHH", raw)
    if not check or size != len(raw):
        return None
    pseudo = IPv4Address(src).packed + IPv4Address(dst).packed + pack("!HH", 17, size)
    if checksum(pseudo + raw):
        return None
    return sport, dport, raw[8:]


def _udp(event, events, sent, dns, path):
    data = event.data
    fields = data.inputs
    if fields is None:
        return
    receive = data.role == "receive"
    if not receive and data.action != "send":
        return
    raw = bytes.fromhex((fields if receive else data.outputs)["raw"])
    src, dst = fields["src_ip"], fields["dst_ip"]
    if sent is not None:
        # A DNS response reverses the addresses and can have a different length.
        reply = dns is not None and dns.phase == "reply"
        if (src, dst) != ((sent.dst, sent.src) if reply else (sent.src, sent.dst)):
            raise WireError(path, "UDP 调用地址与传输方向不符")
        if receive:
            size = 8 + len(dns.response) if reply else sent.ipBytes - 20
            state = dns or ExchangeState(phase="request")
            if raw != received_body(event, events, sent, state, path, protocol=17, size=size):
                raise WireError(path, "UDP 解码输入与本机接收或重组的字节不符")
    decoded = _datagram(raw, src, dst)
    if data.action == "drop":
        # A user program can choose to reject a valid packet. The native
        # decoder rejects only malformed datagrams.
        if data.builtin and decoded is not None:
            raise WireError(path, "内置 UDP 解码拒绝了完整且校验通过的报文")
        return
    ports = data.outputs if receive else fields
    if decoded != (ports["src_port"], ports["dst_port"], bytes.fromhex(ports["payload"])):
        raise WireError(path, "UDP 首部、校验和或载荷与调用记录不符")


def check_service_call(event, events, sent, dns, path):
    data = event.data
    parent = events[event.parentSeq - 1] if event.parentSeq else None
    if data.role == "receive" and data.protocol in ("ethernet", "ppp", "ipv4", "udp", "rip"):
        # At t=0 the parent of a preheated control frame may have been omitted.
        if parent is None:
            if sent is not None:
                raise WireError(path, "协议接收缺少本机来源")
        elif ((parent.nodeId, parent.portId, parent.traceId, parent.tMs)
              != (event.nodeId, event.portId, event.traceId, event.tMs)):
            raise WireError(path, "协议接收与来源事件的设备、端口、业务或时刻不符")
    if data.protocol != "udp" or event.kind == "PROTOCOL_OFF":
        return
    # A device may invoke a stand-alone sender on startup, outside a flow
    # or a routing advertisement. It has no on-wire datagram to corroborate.
    if data.role == "receive" or sent is not None or parent and parent.kind == "RIP_TX":
        _udp(event, events, sent, dns, path)


def check_disabled_drop(event, events, path):
    if not event.parentSeq:
        return
    parent = events[event.parentSeq - 1]
    if parent.kind != "PROTOCOL_OFF":
        return
    # Outbound filtering can report DROP on the ingress port. A disabled
    # receiver, in contrast, must name the very port that accepted the frame.
    data = parent.data
    if ((event.nodeId, event.traceId, event.tMs) != (parent.nodeId, parent.traceId, parent.tMs)
            or data.role == "receive" and event.portId != parent.portId
            or event.data.reason != f"disabled_{data.protocol}_{data.role}"):
        raise WireError(path, "丢弃原因或设备与本机停用的协议角色不符")
