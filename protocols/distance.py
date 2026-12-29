"""RIPv2 classroom subset. Only LAN prefixes travel over PPP links."""
from ipaddress import IPv4Address, IPv4Network
from struct import Struct, pack

from .ip import Packet
from .wire import FrameError, _UDP, _checksum

GROUP = "224.0.0.9"
RESPONSE = bytes.fromhex("02020000")
ENTRY = Struct("!HH4s4sII")


def pseudo(src, length):
    return IPv4Address(src).packed + IPv4Address(GROUP).packed + pack("!BBH", 0, 17, length)


def response(src, entries):
    body = bytearray(RESPONSE)
    for row in entries:
        net = IPv4Network(row["prefix"])
        body.extend(ENTRY.pack(2, 0, net.network_address.packed, net.netmask.packed, 0, row["metric"]))
    size = len(body) + 8
    udp = _UDP.pack(520, 520, size, 0) + body
    checksum = _checksum(pseudo(src, size) + udp) or 65535
    return Packet(src, GROUP, 0, 1, 17, udp[:6] + pack("!H", checksum) + udp[8:])


def parse_response(packet):
    data = packet.data
    if (packet.dst != GROUP or packet.protocol != 17 or packet.ttl != 1 or packet.mf
            or packet.offset or not 32 <= len(data) <= 512 or (len(data) - 12) % 20
            or data[8:12] != RESPONSE):
        raise FrameError("rip_header")
    src, dst, size, check = _UDP.unpack_from(data)
    if ((src, dst, size) != (520, 520, len(data)) or not check
            or _checksum(pseudo(packet.src, size) + data)):
        raise FrameError("rip_udp")
    rows = []
    for family, tag, address, mask, hop, metric in ENTRY.iter_unpack(data[12:]):
        try:
            net = IPv4Network((address, str(IPv4Address(mask))))
        except ValueError as exc:
            raise FrameError("rip_prefix") from exc
        if (family != 2 or tag or hop or not 1 <= metric <= 16 or net.netmask.packed != mask
                or any(r["prefix"] == str(net) for r in rows)):
            raise FrameError("rip_entry")
        rows.append(dict(prefix=str(net), metric=metric))
    return rows


class DistanceVector:
    """Mixin for a single router. The runner replaces timers with identical keys."""

    def announce(self):
        for port in self.ctx.ports.values():
            if port.medium != "ppp" or not port.up:
                continue
            entries = []
            for prefix, row in sorted(self.routes.items()):
                if row["direct"] and self.ctx.ports[row["portId"]].medium == "ppp":
                    continue
                metric = 16 if row["portId"] == port.id else row["metric"]
                entries.append(dict(prefix=prefix, metric=metric))
            count = min(25, (port.mtu - 32) // 20)
            for start in range(0, len(entries), count):
                group = entries[start:start + count]
                packet = response(port.ip, group)
                self.ctx.emit("RIP_TX", dict(neighborIp=GROUP, payloadHex=packet.data[8:].hex(),
                                             entries=group))
                self.transmit(port, GROUP, packet.encode())

    def learn(self, port, packet):
        if port.medium != "ppp" or packet.src == port.ip:
            raise FrameError("rip_interface")
        decisions = []
        changes = []
        for entry in parse_response(packet):
            prefix = entry["prefix"]
            old = self.routes.get(prefix)
            current = None if not old else dict(prefix=prefix, metric=old["metric"],
                via=old["via"], port=old["portId"], direct=old["direct"])
            choice = self.program.on_entry(port.id, packet.src, entry, current, self.ctx.now_ms)
            action = choice["action"]
            decisions.append(dict(prefix=prefix, advertised=entry["metric"],
                                  candidate=min(16, entry["metric"] + 1), action=action,
                                  reason=choice["reason"]))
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
            self.announce()

    def poison(self, row, reason):
        self.change(row["prefix"], dict(row, metric=16, updatedMs=self.ctx.now_ms), reason)

    def on_timer(self, key):
        if key == "period":
            self.announce()
            self.ctx.after(key, self.settings.period_ms)
        elif key.startswith(("stale:", "gc:")):
            kind, prefix = key.split(":")
            row = self.routes.get(prefix)
            if not row:
                return
            age = self.ctx.now_ms - row["updatedMs"]
            if kind == "stale" and not row["direct"] and row["metric"] < 16 and age >= 12000:
                self.poison(row, "通告超时")
                self.announce()
            elif kind == "gc" and row["metric"] == 16 and age >= 8000:
                self.change(prefix, None, "回收失效路由")
        else:
            super().on_timer(key)
