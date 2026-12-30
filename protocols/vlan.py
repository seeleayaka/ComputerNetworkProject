"""Bridge adapter for a programmable VLAN classifier and tag encoder."""
from . import services, wire


class Vlan:
    def __init__(self, ctx):
        self.ctx = ctx
        config = ctx.extensions.vlan
        self.ports, self.protocol = config["ports"], config["protocol"]

    def _process(self, port, role, raw, values=None):
        settings = self.ports[port]
        result, = self.ctx.extensions.call(self.protocol, role, "on_" + role, port, raw=raw,
                                           values=values, mode=settings["mode"], vlans=settings["vlans"])
        if result["action"] == "drop":
            self.ctx.emit("DROP", dict(reason=result["note"]))
            return None
        return result

    def ingress(self, port, frame):
        raw = frame.ether_type.to_bytes(2) + frame.payload
        result = self._process(port, "receive", raw)
        if result is None:
            return None
        fields = result.get("fields", {})
        vid, typ = fields.get("vid"), fields.get("type")
        if (vid not in self.ports[port]["vlans"] or type(typ) is not int or not 0 <= typ <= 65535
                or typ == 0x8100 or len(result["payload"]) > 1500):
            self.ctx.emit("DROP", dict(reason="vlan_invalid_classification"))
            return None
        return vid, wire.Ethernet(frame.dst, frame.src, typ, result["payload"])

    def send(self, port, vid, frame):
        result = self._process(port, "send", frame.payload, dict(vid=vid, type=frame.ether_type))
        if result is None:
            return
        raw = result["raw"]
        tagged = self.ports[port]["mode"] == "trunk"
        inner = raw[4:] if tagged else raw
        if ((tagged and (raw[:2] != b"\x81\x00" or int.from_bytes(raw[2:4]) & 4095 != vid))
                or inner != frame.ether_type.to_bytes(2) + frame.payload):
            self.ctx.emit("DROP", dict(reason="vlan_invalid_tag"))
            return
        services.send_ethernet(self.ctx, port, frame.dst, frame.src, int.from_bytes(raw[:2]), raw[2:])
