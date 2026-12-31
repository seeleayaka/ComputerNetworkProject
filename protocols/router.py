from ipaddress import IPv4Address, IPv4Network

from . import echo, internet, services
from .distance import DistanceVector, GROUP
from .ip import Packet
from .lan import Endpoint


class Router(DistanceVector, Endpoint):
    def __init__(self, ctx, bindings, settings):
        super().__init__(ctx, settings)
        self.program = bindings.get("rip")
        self.rip_options = getattr(ctx, "configuration", {}).get("rip", {})
        self.routes = {}

    def on_start(self):
        if not getattr(self.ctx, "participates", lambda _: True)("ipv4"):
            return
        for port in self.ctx.ports.values():
            if port.up and port.ip is not None:
                self.direct(port)
        if not getattr(self.ctx, "participates", lambda _: True)("rip"):
            return
        self.announce()
        self.ctx.after("period", -self.ctx.now_ms if self.ctx.now_ms < 0 else self.update_period())

    def direct(self, port):
        prefix = str(IPv4Network((port.ip, port.bits), strict=False))
        self.change(prefix, dict(prefix=prefix, metric=1, via=None, portId=port.id,
                                 direct=True, updatedMs=self.ctx.now_ms), "直连网段")

    def change(self, prefix, row, reason):
        old = self.routes.pop(prefix, None)
        self.ctx.cancel("stale:" + prefix)
        self.ctx.cancel("gc:" + prefix)
        if row:
            self.routes[prefix] = row
            if row["metric"] == 16:
                self.ctx.after("gc:" + prefix, self.rip_options.get("garbageMs", 8000))
            elif not row["direct"]:
                self.ctx.after("stale:" + prefix, self.rip_options.get("timeoutMs", 12000))
        self.ctx.emit("ROUTE", dict(prefix=prefix, before=old, after=row, reason=reason,
                                    patch=self.patch("routes", self.routes)))

    def lookup(self, target):
        address = IPv4Address(target)
        candidates = [r for r in self.routes.values() if r["metric"] < 16
                      and self.ctx.ports[r["portId"]].up and address in IPv4Network(r["prefix"])]
        return max(candidates, key=lambda r: IPv4Network(r["prefix"]).prefixlen, default=None)

    def on_link(self, port_id, up):
        super().on_link(port_id, up)
        if not getattr(self.ctx, "participates", lambda _: True)("ipv4"):
            return
        if up and self.ctx.ports[port_id].ip is not None:
            self.direct(self.ctx.ports[port_id])
        else:
            for row in list(self.routes.values()):
                if row["portId"] == port_id and row["metric"] < 16:
                    self.poison(row, "接口断开")
        if getattr(self.ctx, "participates", lambda _: True)("rip"):
            self.announce_change()

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        port = self.ctx.ports[self.ctx.input_port]
        self.send_application(port, packet_id, dst_ip, ip_bytes, ttl, df, self.ctx.traffic)

    def select_target(self, port, dst_ip, direct):
        route = self.lookup(dst_ip)
        if not route:
            return None, "no_route"
        if route["portId"] != port.id:
            return None, "route_egress_mismatch"
        return route["via"] or dst_ip, None

    def source_route(self, port, target, packet):
        return self.lookup(packet.dst)

    def error(self, packet, reason, kind, code, mtu=None):
        self.drop(reason)
        if not getattr(self.ctx, "participates", lambda _: True)("icmp"):
            return
        if packet.offset or (packet.protocol == 1 and not echo.is_echo(packet.data)):
            return
        route = self.lookup(packet.src)
        if not route:
            self.ctx.emit("ICMP", dict(type=kind, code=code, mtu=mtu, phase="undeliverable"))
            return
        port = self.ctx.ports[route["portId"]]
        reply = internet.error_packet(self.ctx, port, packet, kind, code, mtu)
        if reply is None:
            return
        self.ctx.emit("ICMP", dict(type=kind, code=code, mtu=mtu, phase="generated"))
        self.send_control(port, route["via"] or packet.src, reply)

    def send_control(self, port, target, packet):
        if not services.enabled(self.ctx, "ipv4", "send", port.id):
            return
        action, parts = internet.outgoing(self.ctx, packet, port, control=True)
        if action == "send":
            self.transmit(port, target, parts[0].encode())
        else:
            self.drop("ipv4_send_drop")

    def receive_ip(self, port, raw):
        packet = Packet.parse(raw)
        if packet.dst == GROUP or any(p.ip == packet.dst for p in self.ctx.ports.values()):
            packet = self.receiver.receive(packet, port.id)
            if packet is None:
                return
            if packet.dst == GROUP:
                self.learn(port, packet)
            elif packet.protocol == 1 and not echo.is_echo(packet.data):
                internet.receive_error(self.ctx, port, packet)
            elif getattr(self.ctx, "local_destination", False):
                self.deliver_application(port, packet, self.ctx.traffic)
            else:
                self.drop("local_protocol")
            return
        if not services.enabled(self.ctx, "ipv4", "forward", port.id):
            return
        route = self.lookup(packet.dst)
        if not route:
            if packet.ttl <= 1:
                self.error(packet, "ttl_expired", 11, 0)
            else:
                self.error(packet, "no_route", 3, 0)
            return
        out = self.ctx.ports[route["portId"]]
        action, parts = internet.outgoing(self.ctx, packet, out, ingress=port.id, route=route)
        if action == "drop":
            self.drop("ipv4_forward_drop")
            return
        if action == "ttl_exceeded":
            self.error(packet, "ttl_expired", 11, 0)
            return
        if action == "need_fragment":
            self.error(packet, "df_mtu" if packet.df else "need_fragment", 3, 4, out.mtu)
            return
        self.ctx.emit("SPLIT" if len(parts) > 1 else "FORWARD",
                      dict(ingress=port.id, egress=out.id, mtu=out.mtu, route=route,
                           headerIn=packet.fields(), headersOut=[p.fields() for p in parts]))
        for part in parts:
            self.transmit(out, route["via"] or packet.dst, part.encode())
