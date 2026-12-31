"""Native port services. Use exactly the same codecs as the full IP stack."""
from types import SimpleNamespace

from . import dns, services, wire


def inject(ctx, stack, port_id, body):
    port = ctx.ports[port_id]
    kind = body["kind"]
    if kind == "arp":
        stack.transmit(port, body["targetIp"], query=getattr(ctx, "explicit_network", False))
    elif kind == "ethernet":
        services.send_ethernet(ctx, port_id, body["dst"], body.get("src", port.mac),
                               body["etherType"], bytes.fromhex(body["payload"]))
    elif kind == "ppp":
        services.send_ppp(ctx, port_id, bytes.fromhex(body["payload"]))
    elif kind == "raw":
        # Deliberately bypass the encoder. The receiving codec owns the FCS verdict.
        ctx.send(port_id, bytes.fromhex(body["raw"]))
    else:
        raise ValueError("未知的本层输入")


def receive(ctx, port_id, raw):
    port = ctx.ports[port_id]
    try:
        if port.medium == "ppp":
            payload = services.receive_ppp(ctx, port_id, raw)
            return dict(medium="ppp", payload=payload.hex())
        frame = services.receive_ethernet(ctx, port_id, raw)
        if frame.dst not in (wire.BROADCAST, port.mac.lower()):
            ctx.emit("DROP", dict(reason="mac_filter"))
            return None
        return dict(medium="ethernet", src=frame.src, dst=frame.dst,
                    etherType=frame.ether_type, payload=frame.payload.hex())
    except wire.FrameError as exc:
        ctx.emit("DROP", dict(reason=str(exc)))
        return None


def deliver(stack, pid, service, peer, number, raw, opened):
    """Only the first selected protocol sees the bytes. No lower codec is called."""
    ctx = stack.ctx
    port = ctx.ports[pid]
    traffic = ctx.traffic
    try:
        if service == "network":
            stack.receive_ip(port, raw)
        elif service == "message" and traffic["kind"] == "dns":
            question = dns.Question(traffic["name"], number)
            ports = ((dns.PORT, question.client_port) if number in stack.dns_requests
                     else (question.client_port, dns.PORT))
            stack.receive_dns(port, peer, number, traffic, *ports, raw)
        elif traffic and traffic["kind"] == "extension":
            if service == "datagram" and stack.extended.carrier == "udp":
                stack.extended.receive_ip(port, SimpleNamespace(src=peer, dst=port.ip, data=raw, protocol=17))
            else:
                stack.extended.receive_service(raw, opened)
        elif service == "datagram":
            message = SimpleNamespace(src=peer, dst=port.ip, data=raw)
            args = services.decode_udp(ctx, pid, message)
            if traffic and traffic["kind"] == "dns":
                stack.receive_dns(port, peer, number, traffic, *args)
            else:
                wire.check_application(number, *args, traffic=traffic)
                ctx.emit("DELIVER", dict(dst=port.ip, ipBytes=len(raw) + 20))
        else:
            raise wire.FrameError("unexpected_service")
    except wire.FrameError as exc:
        ctx.emit("DROP", dict(reason=str(exc)))
