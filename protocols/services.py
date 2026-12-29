"""Local dispatch between protocol services. No device is passed to a policy."""
from netsim.api import BadDecision, DeviceContext

from . import ppp, wire

# Older checkouts have the original ARP interceptor and no checked handoff.
# They can still run the original scenarios and must not claim extra roles.
EXPLICIT = hasattr(DeviceContext, "use_explicit_arp")
ROLES = (
    ("ethernet", "send"), ("ethernet", "receive"),
    ("ppp", "send"), ("ppp", "receive"),
    ("udp", "send"), ("udp", "receive"), ("rip", "send"),
    ("ipv4", "send"), ("ipv4", "forward"), ("ipv4", "receive"),
    ("icmp", "send"), ("icmp", "receive"),
)


def require(condition, message):
    if not condition:
        raise BadDecision(message)


def decide(ctx, protocol, role, callback, *, port_id=None, validate=None, **inputs):
    if not EXPLICIT:
        return None

    def checked(result):
        try:
            validate(result)
        except wire.FrameError as exc:
            raise BadDecision("回调结果与线上协议不符") from exc

    return ctx.decide(protocol, role, callback, port_id=port_id,
                      validate=checked if validate else None, **inputs)


def send_ethernet(ctx, port_id, dst, src, ether_type, payload, *, forwarded=None):
    """A transparent switch preserves the exact input bytes unless re-encoding."""
    def verify(result):
        if result["action"] == "send":
            frame = wire.read_ethernet(result["raw"])
            require((frame.dst, frame.src, frame.ether_type) == (dst.lower(), src.lower(), ether_type)
                    and len(frame.payload) == max(46, len(payload)) and frame.payload.startswith(payload),
                    "以太网帧头或载荷与上层提交不符")

    choice = decide(ctx, "ethernet", "send", "on_encode", port_id=port_id, validate=verify,
                    src=src, dst=dst, ether_type=ether_type, payload=payload)
    if choice is None:
        raw = forwarded if forwarded is not None else wire.ethernet(dst, src, ether_type, payload)
    elif choice["action"] == "drop":
        ctx.emit("DROP", dict(reason="ethernet_send_drop"))
        return
    else:
        raw = choice["raw"]
    ctx.send(port_id, raw)


def receive_ethernet(ctx, port_id, raw):
    def decoded(result):
        return wire.Ethernet(result["dst"].lower(), result["src"].lower(),
                             result["ether_type"], result["payload"])

    def verify(result):
        if result["action"] == "accept":
            require(decoded(result) == wire.read_ethernet(raw), "以太网解码结果与帧不符")

    choice = decide(ctx, "ethernet", "receive", "on_decode", port_id=port_id,
                    validate=verify, raw=raw)
    if choice is None:
        return wire.read_ethernet(raw)
    if choice["action"] == "drop":
        raise wire.FrameError("ethernet_receive_drop")
    return decoded(choice)


def send_ppp(ctx, port_id, payload):
    def verify(result):
        if result["action"] == "send":
            require(ppp.decode(result["raw"]) == payload, "PPP 编码改变了 IP 报文")

    choice = decide(ctx, "ppp", "send", "on_encode", port_id=port_id, validate=verify, payload=payload)
    if choice is not None and choice["action"] == "drop":
        ctx.emit("DROP", dict(reason="ppp_send_drop"))
        return
    ctx.send(port_id, ppp.encode(payload) if choice is None else choice["raw"])


def receive_ppp(ctx, port_id, raw):
    def verify(result):
        if result["action"] == "accept":
            require(result["payload"] == ppp.decode(raw), "PPP 解码结果与帧不符")

    choice = decide(ctx, "ppp", "receive", "on_decode", port_id=port_id, validate=verify, raw=raw)
    if choice is None:
        return ppp.decode(raw)
    if choice["action"] == "drop":
        raise wire.FrameError("ppp_receive_drop")
    return choice["payload"]


def encode_udp(ctx, port_id, src, dst, src_port, dst_port, payload):
    def verify(result):
        if result["action"] == "send":
            require(wire.read_udp(src, dst, result["raw"]) == (src_port, dst_port, payload),
                    "UDP 报文与提交的端口或数据不符")

    choice = decide(ctx, "udp", "send", "on_encode", port_id=port_id, validate=verify,
                    src_ip=src, dst_ip=dst, src_port=src_port, dst_port=dst_port, payload=payload)
    if choice is None:
        return wire.udp(src, dst, src_port, dst_port, payload)
    if choice["action"] == "drop":
        ctx.emit("DROP", dict(reason="udp_send_drop"))
        return None
    return choice["raw"]


def decode_udp(ctx, port_id, packet):
    def decoded(result):
        return result["src_port"], result["dst_port"], result["payload"]

    def verify(result):
        if result["action"] == "accept":
            require(decoded(result) == wire.read_udp(packet.src, packet.dst, packet.data),
                    "UDP 解码结果与报文不符")

    choice = decide(ctx, "udp", "receive", "on_decode", port_id=port_id, validate=verify,
                    src_ip=packet.src, dst_ip=packet.dst, raw=packet.data)
    if choice is None:
        return wire.read_udp(packet.src, packet.dst, packet.data)
    if choice["action"] == "drop":
        raise wire.FrameError("udp_receive_drop")
    return decoded(choice)
