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
        extended = sent.traffic and sent.traffic["kind"] == "extension"
        reply = (dns is not None and dns.phase == "reply") or (extended and src == sent.dst)
        if (src, dst) != ((sent.dst, sent.src) if reply else (sent.src, sent.dst)):
            raise WireError(path, "UDP 调用地址与传输方向不符")
        if receive:
            size = len(raw) if extended else (8 + len(dns.response) if reply else sent.ipBytes - 20)
            state = dns or ExchangeState(phase="reply" if reply else "request")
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


def _same_call(event, cause, *, port=True):
    return (event is not None and cause is not None and event.parentSeq == cause.seq
            and (event.nodeId, event.traceId, event.tMs) == (cause.nodeId, cause.traceId, cause.tMs)
            and (not port or event.portId == cause.portId))


def _check_udp_boundary(event, parent, events, sent, path, direct):
    """RIP advertises per exit. Its triggering event can name the ingress port."""
    data = event.data
    send = data.role == "send"
    routing = send and parent is not None and parent.kind == "RIP_TX"
    if send:
        if not _same_call(event, parent, port=not routing):
            raise WireError(path, "UDP 发送与来源事件的设备、端口、业务或时刻不符")
        if direct and parent.kind not in ("SEND", "DNS", "EXTENSION"):
            raise WireError(path, "直接传送的 UDP 缺少相应的输入")
        if sent is not None and not direct and (parent.kind != "SUBNET" or (
                event.kind == "PROTOCOL" and data.inputs and parent.data.ip != data.inputs["src_ip"])):
            raise WireError(path, "UDP 发送缺少同一端口的子网选择")
    disabled = event.kind == "PROTOCOL_OFF"
    if not disabled and data.action != "drop":
        return
    after = events[event.seq] if event.seq < len(events) else None
    if (not _same_call(after, event, port=not routing) or after.kind != "DROP"):
        raise WireError(path, "UDP 停用或拒收后缺少同一次本机丢弃")
    if disabled:
        reasons = {f"disabled_udp_{data.role}"}
    elif data.builtin:
        reasons = {"udp_header", "udp_checksum", "rip_udp"}
    else:
        reasons = {f"udp_{data.role}_drop"}
    if after.data.reason not in reasons:
        raise WireError(path, "UDP 调用与实际丢弃原因不符")


def check_service_call(event, events, sent, dns, path, *, direct=False):
    data = event.data
    parent = events[event.parentSeq - 1] if event.parentSeq else None
    if data.role == "receive" and data.protocol in ("ethernet", "ppp", "ipv4", "udp", "rip"):
        # At t=0 the parent of a preheated control frame may have been omitted.
        if parent is None:
            if sent is not None:
                raise WireError(path, "协议接收缺少本机来源")
        elif not _same_call(event, parent):
            raise WireError(path, "协议接收与来源事件的设备、端口、业务或时刻不符")
    if data.protocol != "udp":
        return
    # A device may invoke a stand-alone sender on startup, outside a flow
    # or a routing advertisement. It has no on-wire datagram to corroborate.
    if data.role == "receive" or sent is not None or parent and parent.kind == "RIP_TX":
        _check_udp_boundary(event, parent, events, sent, path, direct)
        if event.kind == "PROTOCOL":
            _udp(event, events, sent, dns, path)


def check_disabled_drop(event, events, path):
    parent = events[event.parentSeq - 1] if event.parentSeq else None
    if parent is None or parent.kind != "PROTOCOL_OFF":
        if event.data.reason.startswith("disabled_"):
            raise WireError(path, "停用导致的丢弃必须指向本机停用事件")
        return
    # Outbound filtering can report DROP on the ingress port. A disabled
    # receiver, in contrast, must name the very port that accepted the frame.
    data = parent.data
    if (not _same_call(event, parent, port=data.role == "receive")
            or event.data.reason != f"disabled_{data.protocol}_{data.role}"):
        raise WireError(path, "丢弃原因或设备与本机停用的协议角色不符")
