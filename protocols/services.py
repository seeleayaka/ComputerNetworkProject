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
    ("icmp", "send"), ("icmp", "receive"), ("icmp", "initiator"), ("icmp", "responder"),
)


def require(condition, message):
    if not condition:
        raise BadDecision(message)


def allowed(ctx, protocol, role, port_id):
    """Ask once at the actual entry point. A refusal already records PROTOCOL_OFF."""
    check = getattr(ctx, "allow_protocol", None)
    return check is None or check(protocol, role, port_id=port_id)


def enabled(ctx, protocol, role, port_id):
    if allowed(ctx, protocol, role, port_id):
        return True
    ctx.emit("DROP", dict(reason=f"disabled_{protocol}_{role}"))
    return False


def require_receive(ctx, protocol, port_id):
    # Endpoint.on_frame and Switch.on_frame own the single DROP on receive.
    if not allowed(ctx, protocol, "receive", port_id):
        raise wire.FrameError(f"disabled_{protocol}_receive")


def observe(ctx, protocol, role, callback, port_id, inputs, **result):
    if getattr(ctx, "capture_builtins", False):
        ctx.observe_builtin(protocol, role, callback, inputs=inputs, result=result, port_id=port_id)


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


def _encode(ctx, protocol, port_id, inputs, verify, native):
    if not enabled(ctx, protocol, "send", port_id):
        return None
    choice = decide(ctx, protocol, "send", "on_encode", port_id=port_id, validate=verify, **inputs)
    if choice is None:
        raw = native()
        observe(ctx, protocol, "send", "on_encode", port_id, inputs,
                action="send", raw=raw, reason="完成封装与校验")
        return raw
    if choice["action"] == "drop":
        ctx.emit("DROP", dict(reason=f"{protocol}_send_drop"))
        return None
    return choice["raw"]


def _decode(ctx, protocol, port_id, inputs, fields, native, unpack, error):
    require_receive(ctx, protocol, port_id)

    def verify(result):
        if result["action"] == "accept":
            require(unpack(result) == native(), error)

    choice = decide(ctx, protocol, "receive", "on_decode", port_id=port_id, validate=verify, **inputs)
    if choice is not None:
        if choice["action"] == "drop":
            raise wire.FrameError(f"{protocol}_receive_drop")
        return unpack(choice)
    try:
        decoded = native()
    except wire.FrameError as exc:
        observe(ctx, protocol, "receive", "on_decode", port_id, inputs,
                action="drop", reason=str(exc), **dict.fromkeys(fields))
        raise
    if getattr(ctx, "capture_builtins", False):
        observe(ctx, protocol, "receive", "on_decode", port_id, inputs,
                action="accept", reason="校验通过", **dict(zip(fields, decoded, strict=True)))
    return decoded


def send_ethernet(ctx, port_id, dst, src, ether_type, payload, *, forwarded=None):
    """A transparent switch preserves the exact input bytes unless re-encoding."""
    def verify(result):
        if result["action"] == "send":
            frame = wire.read_ethernet(result["raw"])
            require((frame.dst, frame.src, frame.ether_type) == (dst.lower(), src.lower(), ether_type)
                    and len(frame.payload) == max(46, len(payload)) and frame.payload.startswith(payload),
                    "以太网帧头或载荷与上层提交不符")

    inputs = dict(src=src, dst=dst, ether_type=ether_type, payload=payload)
    raw = _encode(ctx, "ethernet", port_id, inputs, verify,
                  lambda: forwarded if forwarded is not None else wire.ethernet(dst, src, ether_type, payload))
    if raw is not None:
        ctx.send(port_id, raw)


def receive_ethernet(ctx, port_id, raw):
    def decoded(result):
        return wire.Ethernet(result["dst"].lower(), result["src"].lower(),
                             result["ether_type"], result["payload"])

    return _decode(ctx, "ethernet", port_id, dict(raw=raw), wire.Ethernet._fields,
                   lambda: wire.read_ethernet(raw), decoded, "以太网解码结果与帧不符")


def send_ppp(ctx, port_id, payload):
    def verify(result):
        if result["action"] == "send":
            require(ppp.decode(result["raw"]) == payload, "PPP 编码改变了 IP 报文")

    raw = _encode(ctx, "ppp", port_id, dict(payload=payload), verify, lambda: ppp.encode(payload))
    if raw is not None:
        ctx.send(port_id, raw)


def receive_ppp(ctx, port_id, raw):
    payload, = _decode(ctx, "ppp", port_id, dict(raw=raw), ("payload",),
                       lambda: (ppp.decode(raw),), lambda result: (result["payload"],),
                       "PPP 解码结果与帧不符")
    return payload


def encode_udp(ctx, port_id, src, dst, src_port, dst_port, payload):
    def verify(result):
        if result["action"] == "send":
            require(wire.read_udp(src, dst, result["raw"]) == (src_port, dst_port, payload),
                    "UDP 报文与提交的端口或数据不符")

    inputs = dict(src_ip=src, dst_ip=dst, src_port=src_port, dst_port=dst_port, payload=payload)
    return _encode(ctx, "udp", port_id, inputs, verify,
                   lambda: wire.udp(src, dst, src_port, dst_port, payload))


def decode_udp(ctx, port_id, packet):
    def decoded(result):
        return result["src_port"], result["dst_port"], result["payload"]

    inputs = dict(src_ip=packet.src, dst_ip=packet.dst, raw=packet.data)
    return _decode(ctx, "udp", port_id, inputs, ("src_port", "dst_port", "payload"),
                   lambda: wire.read_udp(packet.src, packet.dst, packet.data), decoded,
                   "UDP 解码结果与报文不符")
