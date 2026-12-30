"""IPv4 and ICMP service handoffs with the invariants of the v1 network."""
from dataclasses import replace

from . import services, wire
from .ip import Packet


def header(packet, *, constructing=False):
    fields = packet.fields()
    del fields["hex"]
    if constructing:
        fields["checksum"] = 0
    return fields


def route_snapshot(row):
    return dict(prefix=row["prefix"], metric=row["metric"], via=row["via"],
                port=row["portId"], direct=row["direct"])


def _validate_parts(packet, parts, ttl, mtu, control):
    """Check coverage by offset. The submitted order still determines wire order."""
    services.require(ttl > 0, "TTL 耗尽时不能继续发送")
    services.require(len(parts) == 1 or not (control or packet.df), "不得拆分控制报文或 DF 报文")
    cursor = 0
    for part in sorted(parts, key=lambda p: p.offset):
        end = cursor + len(part.data)
        expected = replace(packet, ttl=ttl, offset=packet.offset + cursor // 8,
                           mf=packet.mf or end < len(packet.data), data=packet.data[cursor:end])
        services.require(part == expected and part.data and len(part.data) + 20 <= mtu,
                         "首部、载荷、分片或出口 MTU 不符")
        cursor = end
    services.require(cursor == len(packet.data), "分片没有完整覆盖输入")


def outgoing(ctx, packet, out, *, ingress=None, route=None, control=False):
    """Return a terminal action or checked packets from either source or forwarding."""
    forward = ingress is not None
    ttl = packet.ttl - int(forward)
    oversized = len(packet.data) + 20 > out.mtu
    parts = []

    def verify(result):
        action = result["action"]
        if action == "send":
            for raw in result["packets"]:
                part = Packet.parse(raw)
                services.require(len(raw) == 20 + len(part.data), "IP 报文末尾有多余字节")
                parts.append(part)
            _validate_parts(packet, parts, ttl, out.mtu, control)
        elif action == "ttl_exceeded":
            services.require(ttl <= 0, "TTL 尚未耗尽")
        elif action == "need_fragment":
            services.require(oversized and ttl > 0, "报文未超出口 MTU 或已耗尽 TTL")

    values = dict(header=header(packet, constructing=not forward), payload=packet.data, mtu=out.mtu)
    if forward:
        values.update(ingress=ingress, route=route_snapshot(route))
    role = "forward" if forward else "send"
    choice = services.decide(ctx, "ipv4", role, "on_" + role, port_id=ingress or out.id,
                             validate=verify, **values)
    if choice is not None:
        return choice["action"], parts
    if ttl <= 0:
        action, reason = "ttl_exceeded", "转发时 TTL 耗尽"
    elif packet.df and oversized:
        action, reason = "need_fragment", "超过出口 MTU 且禁止分片"
    else:
        parts = replace(packet, ttl=ttl).fragments(out.mtu)
        action, reason = "send", "按出口 MTU 分片" if len(parts) > 1 else "符合出口 MTU"
    if getattr(ctx, "capture_builtins", False):
        services.observe(ctx, "ipv4", role, "on_" + role, ingress or out.id, values,
                         action=action, packets=[part.encode() for part in parts], reason=reason)
    return action, parts


def receive(ctx, port_id, packet, previous, complete):
    """The program sees only previously accepted pieces and the current input."""
    def verify(result):
        if result["action"] == "deliver":
            services.require(complete is not None and result["payload"] == complete.data,
                             "不得提前交付或改写重组载荷")
        if result["action"] == "wait":
            services.require(complete is None, "分片已经收齐")

    pieces = [dict(offset=p.offset, mf=p.mf, payload=p.data) for p in previous]
    inputs = dict(header=header(packet), payload=packet.data, pieces=pieces)
    choice = services.decide(ctx, "ipv4", "receive", "on_receive", port_id=port_id,
                             validate=verify, **inputs)
    if choice is None:
        services.observe(ctx, "ipv4", "receive", "on_receive", port_id, inputs,
                         action="deliver" if complete else "wait",
                         payload=complete.data if complete else None,
                         reason="报文完整" if complete else "等待剩余分片")
        return complete
    if choice["action"] == "drop":
        raise wire.FrameError("ipv4_receive_drop")
    if choice["action"] == "wait":
        return None
    return replace(complete, data=choice["payload"])


def error_packet(ctx, out, packet, kind, code, mtu):
    if not services.allowed(ctx, "icmp", "send", out.id):
        return None
    reference = packet.icmp(out.ip, kind, code, mtu)

    def verify(result):
        if result["action"] == "send":
            services.require(result["raw"] == reference.data, "差错类型、引用原报或校验和错误")

    inputs = dict(type=kind, code=code, mtu=mtu, original=reference.data[8:])
    choice = services.decide(ctx, "icmp", "send", "on_error", port_id=out.id, validate=verify, **inputs)
    if choice is None:
        services.observe(ctx, "icmp", "send", "on_error", out.id, inputs,
                         action="send", raw=reference.data, reason="生成差错并引用原报")
        return reference
    if choice["action"] == "drop":
        return None
    return replace(reference, data=choice["raw"])


def receive_error(ctx, port, packet):
    services.require_receive(ctx, "icmp", port.id)
    data = packet.read_error()
    inputs = dict(type=data["type"], code=data["code"], mtu=data["mtu"], original=packet.data[8:])
    choice = services.decide(ctx, "icmp", "receive", "on_receive", port_id=port.id, **inputs)
    if choice is None:
        services.observe(ctx, "icmp", "receive", "on_receive", port.id, inputs,
                         action="accept", reason="差错报文校验通过")
    elif choice["action"] == "ignore":
        raise wire.FrameError("icmp_ignored")
    ctx.emit("ICMP", data)
