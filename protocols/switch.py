"""Learning switch adapted from lab/core f68dd4b netsim/runner/probe.py."""
from netsim.api import Bindings, DeviceContext
from . import services, wire
from .vlan import Vlan

FDB_AGE_MS = 300_000


def _patch(ctx: DeviceContext, name: str, table: dict) -> list[dict]:
    return [{"path": f"/nodes/{ctx.node_id}/{name}", "value": [table[k] for k in sorted(table)]}]


class Switch:
    def __init__(self, ctx: DeviceContext, bindings: Bindings):
        self.ctx, self.program = ctx, bindings.get("bridge")
        self.fdb: dict[str, dict] = {}
        self.vlan = Vlan(ctx) if getattr(ctx, "extensions", None) and ctx.extensions.vlan else None

    def on_start(self):
        pass

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        raise ValueError("交换机不能作为业务源主机")

    def on_frame(self, port_id, raw):
        try:
            frame = services.receive_ethernet(self.ctx, port_id, raw)
        except wire.FrameError as exc:
            self.ctx.emit("DROP", {"reason": str(exc)})
            return
        if not services.enabled(self.ctx, "bridge", "forward", port_id) or self.program is None:
            return
        vid = None
        if self.vlan:
            result = self.vlan.ingress(port_id, frame)
            if result is None:
                return
            vid, frame = result
        # The user's policy sees only the table as it was before this frame.
        header = dict(src=frame.src, dst=frame.dst, ether_type=frame.ether_type)
        ports = tuple(p.id for p in self.ctx.ports.values() if p.up and
                      (not self.vlan or vid in self.vlan.ports[p.id]["vlans"]))
        current = {row["mac"]: row["portId"] for row in self.fdb.values() if row.get("vlan") == vid}
        options = dict(vlan_id=vid) if self.vlan else {}
        decision = self.program.on_frame(port_id, header, ports, current, self.ctx.now_ms, **options)
        event = dict(srcMac=frame.src, dstMac=frame.dst, ingress=port_id, **decision)
        if vid is not None:
            event["vlan"] = vid
        if decision["learn"]:
            key = f"{vid}/{frame.src}" if vid is not None else frame.src
            self.fdb[key] = dict(mac=frame.src, portId=port_id, learnedMs=self.ctx.now_ms)
            if vid is not None:
                self.fdb[key]["vlan"] = vid
            self.ctx.after("fdb:" + key, FDB_AGE_MS)
            event["patch"] = _patch(self.ctx, "fdb", self.fdb)
        self.ctx.emit("SWITCH", event)
        if self.vlan and len(ports) == 1:
            self.ctx.emit("DROP", dict(reason="vlan_no_egress"))
        for output in decision["outputs"]:
            if self.vlan:
                self.vlan.send(output, vid, frame)
            else:
                services.send_ethernet(self.ctx, output, *frame, forwarded=raw)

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
