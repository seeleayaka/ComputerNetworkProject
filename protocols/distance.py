"""RIPv2 classroom subset. Only LAN prefixes travel over PPP links."""
from functools import lru_cache
from ipaddress import IPv4Address, IPv4Network
from struct import Struct

from . import services, wire
from .internet import route_snapshot
from .ip import Packet
from .wire import FrameError

GROUP = "224.0.0.9"
RESPONSE = bytes.fromhex("02020000")
ENTRY = Struct("!HH4s4sII")
INTERFACE_COST = 1


# Ports and update periods often repeat a prefix. Only share immutable address
# conversions, never entries, metrics, neighbour state or policy results.
@lru_cache(maxsize=256)
def _pack_prefix(prefix):
    net = IPv4Network(prefix)
    return net.network_address.packed, net.netmask.packed


@lru_cache(maxsize=256)
def _read_prefix(address, mask):
    try:
        net = IPv4Network((address, str(IPv4Address(mask))))
    except ValueError as exc:
        raise FrameError("rip_prefix") from exc
    if net.netmask.packed != mask:  # IPv4Network also accepts wildcard masks.
        raise FrameError("rip_entry")
    return str(net)


def encode_entries(entries):
    body = bytearray(RESPONSE)
    for row in entries:
        address, mask = _pack_prefix(row["prefix"])
        body.extend(ENTRY.pack(2, 0, address, mask, 0, row["metric"]))
    return bytes(body)


def response(src, entries):
    return Packet(src, GROUP, 0, 1, 17, wire.udp(src, GROUP, 520, 520, encode_entries(entries)))


def parse_response(packet, ctx=None, port_id=None):
    if (packet.dst != GROUP or packet.protocol != 17 or packet.ttl != 1 or packet.mf
            or packet.offset):
        raise FrameError("rip_header")
    try:
        src, dst, data = (wire.read_udp(packet.src, packet.dst, packet.data) if ctx is None
                          else services.decode_udp(ctx, port_id, packet))
    except FrameError as exc:
        if str(exc) in ("udp_receive_drop", "disabled_udp_receive"):
            raise
        raise FrameError("rip_udp") from exc
    if (src, dst) != (520, 520):
        raise FrameError("rip_udp")
    if not 24 <= len(data) <= 504 or (len(data) - 4) % 20 or data[:4] != RESPONSE:
        raise FrameError("rip_header")
    rows = []
    seen = set()
    for family, tag, address, mask, hop, metric in ENTRY.iter_unpack(data[4:]):
        prefix = _read_prefix(address, mask)
        if family != 2 or tag or hop or not 1 <= metric <= 16 or prefix in seen:
            raise FrameError("rip_entry")
        seen.add(prefix)
        rows.append(dict(prefix=prefix, metric=metric))
    return rows


class DistanceVector:
    """Mixin for a single router. The runner replaces timers with identical keys."""

    def update_period(self):
        return getattr(self, "rip_options", {}).get("periodMs", self.settings.period_ms)

    def interface_mode(self, port):
        return getattr(self, "rip_options", {}).get("interfaces", {}).get(port.id, "active")

    def announce_change(self):
        if getattr(self, "rip_options", {}).get("triggeredUpdates", True):
            self.announce()

    def announce(self):
        for port in self.ctx.ports.values():
            if (port.medium != "ppp" or not port.up or port.ip is None
                    or self.interface_mode(port) != "active"):
                continue
            if not services.allowed(self.ctx, "rip", "send", port.id):
                continue
            routes = [route_snapshot(row) for _, row in sorted(self.routes.items())
                      if not (row["direct"] and self.ctx.ports[row["portId"]].medium == "ppp")]
            def verify(result):
                prefixes = [item["prefix"] for item in result["entries"]]
                services.require(len(set(prefixes)) == len(prefixes)
                                 and set(prefixes) <= {row["prefix"] for row in routes},
                                 "通告中有重复或本机没有的前缀")

            inputs = dict(egress=port.id, neighbor_ip=GROUP, routes=routes)
            choice = services.decide(self.ctx, "rip", "send", "on_advertise", port_id=port.id,
                                     validate=verify, **inputs)
            if choice is None:
                mode = getattr(self, "rip_options", {}).get("reverseMode", "poison")
                entries = [dict(prefix=r["prefix"], metric=16 if mode == "poison" and r["port"] == port.id else r["metric"])
                           for r in routes if mode != "omit" or r["port"] != port.id]
                reason = {"poison": "按出口执行毒性逆转", "omit": "水平分割，省略从同一出口学习的路由",
                          "off": "按本机实际度量通告"}[mode]
                services.observe(self.ctx, "rip", "send", "on_advertise", port.id, inputs,
                                 action="advertise" if entries else "skip", entries=entries,
                                 reason=reason if entries else "没有可通告的网段")
            elif choice["action"] == "skip":
                continue
            else:
                entries = choice["entries"]
            count = min(25, (port.mtu - 32) // 20)
            for start in range(0, len(entries), count):
                group = entries[start:start + count]
                body = encode_entries(group)
                data = dict(neighborIp=GROUP, payloadHex=body.hex(), entries=group)
                if getattr(self.ctx, "explicit_network", False):
                    data["portId"] = port.id
                self.ctx.emit("RIP_TX", data)
                data = services.encode_udp(self.ctx, port.id, port.ip, GROUP, 520, 520, body)
                if data is None:
                    continue
                packet = Packet(port.ip, GROUP, 0, 1, 17, data)
                self.send_control(port, GROUP, packet)

    def learn(self, port, packet):
        if not getattr(self.ctx, "participates", lambda _: True)("rip") or self.interface_mode(port) == "off":
            raise FrameError("rip_inactive")
        if port.medium != "ppp" or packet.src == port.ip:
            raise FrameError("rip_interface")
        decisions = []
        changes = []
        entries = parse_response(packet, self.ctx, port.id)
        if not services.allowed(self.ctx, "rip", "receive", port.id) or self.program is None:
            return
        for entry in entries:
            prefix = entry["prefix"]
            old = self.routes.get(prefix)
            current = route_snapshot(old) if old else None
            choice = self.program.on_entry(port.id, packet.src, entry, current, self.ctx.now_ms)
            action = choice["action"]
            decision = dict(prefix=prefix, advertised=entry["metric"],
                            candidate=min(16, entry["metric"] + INTERFACE_COST), action=action,
                            reason=choice["reason"])
            if getattr(self.ctx, "explicit_network", False):
                decision["interfaceCost"] = INTERFACE_COST
            decisions.append(decision)
            if action != "ignore":
                metric = old["metric"] if action == "refresh" else choice["metric"]
                changes.append((prefix, metric, choice["reason"]))
        self.ctx.emit("RIP_RX", dict(neighborIp=packet.src, payloadHex=packet.data[8:].hex(),
                                     entries=decisions))
        changed = False
        for prefix, metric, reason in changes:
            row = dict(prefix=prefix, metric=metric, via=packet.src, direct=False,
                       portId=port.id, updatedMs=self.ctx.now_ms)
            old = self.routes.get(prefix)
            if not old or old["metric"] != metric or old["via"] != packet.src or old["portId"] != port.id:
                changed = True
            self.change(prefix, row, reason)
        if changed:
            self.announce_change()

    def poison(self, row, reason):
        self.change(row["prefix"], dict(row, metric=16, updatedMs=self.ctx.now_ms), reason)

    def on_timer(self, key):
        if key == "period":
            self.announce()
            self.ctx.after(key, self.update_period())
        elif key.startswith(("stale:", "gc:")):
            kind, prefix = key.split(":")
            row = self.routes.get(prefix)
            if not row:
                return
            age = self.ctx.now_ms - row["updatedMs"]
            settings = getattr(self, "rip_options", {})
            if (kind == "stale" and not row["direct"] and row["metric"] < 16
                    and age >= settings.get("timeoutMs", 12000)):
                self.poison(row, "通告超时")
                self.announce_change()
            elif kind == "gc" and row["metric"] == 16 and age >= settings.get("garbageMs", 8000):
                self.change(prefix, None, "回收失效路由")
        else:
            super().on_timer(key)
