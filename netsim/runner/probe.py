"""Replaceable D2 LAN probe, wired only through the v1 device API.

This exercises the scheduler and user bridge programs before the protocol
package is installed. It deliberately has no router, PPP or fragmentation.
"""

from ipaddress import IPv4Network

from netsim.api import Bindings, DeviceContext, Registry, TraceHandle

from . import probe_frames as wire

ARP_WAIT_MS = 1500
ARP_CACHE_MS = 60_000
FDB_AGE_MS = 300_000


def _patch(ctx: DeviceContext, name: str, table: dict) -> list[dict]:
    return [{"path": f"/nodes/{ctx.node_id}/{name}", "value": [table[k] for k in sorted(table)]}]


class _Host:
    def __init__(self, ctx: DeviceContext, bindings: Bindings):
        self.ctx = ctx
        port, = ctx.ports.values()
        if port.mac is None or port.ip is None or port.bits is None:
            raise ValueError("联调主机需要已解析的 MAC、IP 和前缀长度")
        self.port_id, self.mac, self.ip = port.id, port.mac.lower(), port.ip
        self.network = IPv4Network((port.ip, port.bits), strict=False)
        self.cache: dict[str, dict] = {}
        self.waiting: dict[str, list[tuple[TraceHandle, bytes]]] = {}
        self.delivered: set[tuple[str, int]] = set()

    def on_start(self):
        pass

    def _arp_event(self, op, target, outcome, changed=False):
        data = dict(op=op, targetIp=target, portId=self.port_id, outcome=outcome)
        if changed:
            data["patch"] = _patch(self.ctx, "arp", self.cache)
        self.ctx.emit("ARP", data)

    def _send_ip(self, mac, packet):
        self.ctx.send(self.port_id, wire.ethernet(mac, self.mac, wire.IPV4, packet))

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        port = self.ctx.ports[self.port_id]
        target = IPv4Network((dst_ip, port.bits), strict=False)
        local = target == self.network
        self.ctx.emit("SUBNET", dict(
            ip=self.ip, mask=str(self.network.netmask), localNet=str(self.network.network_address),
            targetNet=str(target.network_address), nextHop=dst_ip if local else port.gateway,
        ))
        if not local:
            self.ctx.emit("DROP", {"reason": "probe_off_subnet"})
            return
        if ip_bytes > port.mtu:
            self.ctx.emit("DROP", {"reason": "probe_mtu_exceeded"})
            return
        packet = wire.datagram(self.ip, dst_ip, packet_id, ip_bytes, ttl, df)
        if dst_ip in self.cache:
            self._arp_event("lookup", dst_ip, "hit")
            self._send_ip(self.cache[dst_ip]["mac"], packet)
            return
        # Keep each datagram's trace outside the shared ARP control exchange.
        queue = self.waiting.setdefault(dst_ip, [])
        queue.append((self.ctx.capture(), packet))
        if len(queue) > 1:
            self._arp_event("lookup", dst_ip, "waiting")
            return
        self.ctx.after("arp:wait:" + dst_ip, ARP_WAIT_MS)
        self._arp_event("request", dst_ip, "sent")
        self.ctx.send(self.port_id, wire.arp(self.mac, self.ip, dst_ip))

    def _receive_arp(self, frame):
        op, sender, target = wire.read_arp(frame)
        if target != self.ip or (op == "reply" and frame.dst != self.mac):
            self._arp_event(op, target, "ignored")
            return
        self.cache[sender] = dict(ip=sender, mac=frame.src, portId=self.port_id,
                                  expiresMs=self.ctx.now_ms + ARP_CACHE_MS)
        self.ctx.after("arp:expire:" + sender, ARP_CACHE_MS)
        self._arp_event(op, target, "learned", changed=True)
        if op == "request":
            self._arp_event("reply", sender, "sent")
            self.ctx.send(self.port_id, wire.arp(self.mac, self.ip, sender, frame.src))
        if sender in self.waiting:
            self.ctx.cancel("arp:wait:" + sender)
            for handle, packet in self.waiting.pop(sender):
                with self.ctx.resume(handle):
                    self._send_ip(frame.src, packet)

    def on_frame(self, port_id, raw):
        try:
            frame = wire.read_ethernet(raw)
            if frame.dst not in (self.mac, wire.BROADCAST):
                raise wire.FrameError("mac_filter")
            if frame.ether_type == wire.ARP:
                self._receive_arp(frame)
                return
            if frame.ether_type != wire.IPV4:
                raise wire.FrameError("unsupported_ethertype")
            sender, ident, size = wire.read_datagram(frame.payload, self.ip)
            if (sender, ident) in self.delivered:
                raise wire.FrameError("duplicate")
            self.delivered.add((sender, ident))
            self.ctx.emit("DELIVER", dict(dst=self.ip, ipBytes=size))
        except wire.FrameError as exc:
            self.ctx.emit("DROP", {"reason": str(exc)})

    def on_timer(self, key):
        if key.startswith("arp:wait:"):
            ip = key.removeprefix("arp:wait:")
            for handle, _ in self.waiting.pop(ip, []):
                with self.ctx.resume(handle):
                    self._arp_event("lookup", ip, "timeout")
                    self.ctx.emit("DROP", {"reason": "arp_timeout"})
        elif key.startswith("arp:expire:"):
            ip = key.removeprefix("arp:expire:")
            if self.cache.pop(ip, None) is not None:
                self._arp_event("expire", ip, "removed", changed=True)

    def on_link(self, port_id, up):
        if not up and self.cache:
            for ip in sorted(self.cache):
                self.ctx.cancel("arp:expire:" + ip)
                del self.cache[ip]
                self._arp_event("flush", ip, "link_down", changed=True)


class _Switch:
    def __init__(self, ctx: DeviceContext, bindings: Bindings):
        self.ctx, self.program = ctx, bindings["bridge"]
        self.fdb: dict[str, dict] = {}

    def on_start(self):
        pass

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        raise ValueError("交换机不能作为业务源主机")

    def on_frame(self, port_id, raw):
        try:
            frame = wire.read_ethernet(raw)
        except wire.FrameError as exc:
            self.ctx.emit("DROP", {"reason": str(exc)})
            return
        # The user's policy sees only the table as it was before this frame.
        header = dict(src=frame.src, dst=frame.dst, ether_type=frame.ether_type)
        ports = tuple(p.id for p in self.ctx.ports.values() if p.up)
        current = {mac: row["portId"] for mac, row in self.fdb.items()}
        decision = self.program.on_frame(port_id, header, ports, current, self.ctx.now_ms)
        event = dict(srcMac=frame.src, dstMac=frame.dst, ingress=port_id, **decision)
        if decision["learn"]:
            self.fdb[frame.src] = dict(mac=frame.src, portId=port_id, learnedMs=self.ctx.now_ms)
            self.ctx.after("fdb:" + frame.src, FDB_AGE_MS)
            event["patch"] = _patch(self.ctx, "fdb", self.fdb)
        self.ctx.emit("SWITCH", event)
        for output in decision["outputs"]:
            self.ctx.send(output, raw)

    def _forget(self, addresses, reason):
        if addresses:
            for mac in addresses:
                del self.fdb[mac]
            self.ctx.emit("DROP", dict(reason=reason, patch=_patch(self.ctx, "fdb", self.fdb)))

    def on_link(self, port_id, up):
        if not up:
            addresses = [mac for mac, row in self.fdb.items() if row["portId"] == port_id]
            for mac in addresses:
                self.ctx.cancel("fdb:" + mac)
            self._forget(addresses, "fdb_link_down")

    def on_timer(self, key):
        mac = key.removeprefix("fdb:")
        if mac in self.fdb:
            self._forget([mac], "fdb_aged")


def probe_registry() -> Registry:
    """A fresh, opt-in registry; leave the standard protocol registry intact."""
    registry = Registry()
    registry.register("host", _Host)
    registry.register("switch", _Switch)
    return registry
