from dataclasses import replace
from ipaddress import IPv4Address, IPv4Network

from .ip import Packet
from .lan import Endpoint


from .distance import DistanceVector, GROUP


class Router(DistanceVector, Endpoint):
    def __init__(self, ctx, bindings, settings):
        super().__init__(ctx, settings)
        self.program = bindings["rip"]
        self.routes = {}

    def on_start(self):
        for port in self.ctx.ports.values():
            if port.up:
                self.direct(port)
        self.announce()
        self.ctx.after("period", -self.ctx.now_ms if self.ctx.now_ms < 0 else self.settings.period_ms)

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
                self.ctx.after("gc:" + prefix, 8000)
            elif not row["direct"]:
                self.ctx.after("stale:" + prefix, 12000)
        self.ctx.emit("ROUTE", dict(prefix=prefix, before=old, after=row, reason=reason,
                                    patch=self.patch("routes", self.routes)))

    def lookup(self, target):
        address = IPv4Address(target)
        candidates = [r for r in self.routes.values() if r["metric"] < 16
                      and self.ctx.ports[r["portId"]].up and address in IPv4Network(r["prefix"])]
        return max(candidates, key=lambda r: IPv4Network(r["prefix"]).prefixlen, default=None)

    def on_link(self, port_id, up):
        super().on_link(port_id, up)
        if up:
            self.direct(self.ctx.ports[port_id])
        else:
            for row in list(self.routes.values()):
                if row["portId"] == port_id and row["metric"] < 16:
                    self.poison(row, "接口断开")
        self.announce()

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        raise ValueError("路由器不是业务源")

    def error(self, packet, reason, kind, code, mtu=None):
        self.drop(reason)
        if packet.offset or packet.protocol == 1:
            return
        route = self.lookup(packet.src)
        self.ctx.emit("ICMP", dict(type=kind, code=code, mtu=mtu,
                                   phase="generated" if route else "undeliverable"))
        if route:
            port = self.ctx.ports[route["portId"]]
            reply = packet.icmp(port.ip, kind, code, mtu)
            self.transmit(port, route["via"] or packet.src, reply.encode())

    def receive_ip(self, port, raw):
        packet = Packet.parse(raw)
        if packet.dst == GROUP:
            self.learn(port, packet)
            return
        if any(p.ip == packet.dst for p in self.ctx.ports.values()):
            if packet.protocol == 1:
                self.ctx.emit("ICMP", packet.read_error())
            else:
                self.drop("local_protocol")
            return
        if packet.ttl <= 1:
            self.error(packet, "ttl_expired", 11, 0)
            return
        route = self.lookup(packet.dst)
        if not route:
            self.error(packet, "no_route", 3, 0)
            return
        out = self.ctx.ports[route["portId"]]
        if packet.df and len(packet.data) + 20 > out.mtu:
            self.error(packet, "df_mtu", 3, 4, out.mtu)
            return
        parts = replace(packet, ttl=packet.ttl - 1).fragments(out.mtu)
        self.ctx.emit("SPLIT" if len(parts) > 1 else "FORWARD",
                      dict(ingress=port.id, egress=out.id, mtu=out.mtu, route=route,
                           headerIn=packet.fields(), headersOut=[p.fields() for p in parts]))
        for part in parts:
            self.transmit(out, route["via"] or packet.dst, part.encode())
