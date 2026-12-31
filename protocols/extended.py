"""Connect independent student codecs to a host's real virtual services."""
from . import services, wire
from .ip import Packet


class Extended:
    def __init__(self, host):
        self.host, self.ctx, self.lab = host, host.ctx, host.ctx.extensions
        self.delivered = set()
        self.serial = {}

    def _path(self):
        key = self.ctx.traffic["protocol"]
        chain = []
        while key in self.lab.items:
            chain.append(self.lab.items[key])
            key = chain[-1]["lower"]
        return chain

    def _peer(self):
        session = self.lab.session
        request = self.ctx.node_id == session["source"]
        traffic = self.ctx.traffic
        local, remote = traffic["srcPort"], traffic["dstPort"]
        return (request, session["dst" if request else "src"], session["dst_mac" if request else "src_mac"],
                local if request else remote, remote if request else local)

    def initiate(self):
        flow = self.ctx.traffic
        self._dispatch(0, "send", values=flow["values"], raw=bytes.fromhex(flow.get("body", "")))

    def timer(self, token):
        _, _, level, role, key = token.split(":")
        self._dispatch(int(level), role, key=key)

    def _dispatch(self, index, role, *, raw=b"", values=None, key=None, close=False, opened=False):
        chain = self._path()
        item, session = chain[index], self.lab.session
        initiator, peer, mac, local_port, peer_port = self._peer()
        port = self.ctx.ports[self.host.pid]
        number = session["packet_id"]
        meta = dict(initiator=initiator, local_ip=port.ip, peer_ip=peer, local_port=local_port,
                    peer_port=peer_port, packet_id=number, flow_id=session["flow_id"], ordinal=session["ordinal"],
                    upper=chain[index - 1]["id"] if index else None, lower=item["lower"], close=close, opened=opened)
        callback = "on_timer" if key else "on_" + role
        for cmd in self.lab.call(item["id"], role, callback, port.id, values=values, raw=raw, key=key, **meta):
            action = cmd["action"]
            if action in ("wait", "cancel"):
                token = f"ext:{number}:{index}:{role}:" + cmd["key"]
                for caller in ("send", "receive"):
                    roles = self.lab.choices.get(item["id"], {})
                    if roles.get(caller, item[caller]) == roles.get(role, item[role]):
                        self.ctx.cancel(f"ext:{number}:{index}:{caller}:" + cmd["key"])
                if action == "wait":
                    self.ctx.after(token, cmd["delay"])
            elif action == "drop":
                self.host.drop(cmd["note"])
            elif action == "down":
                if index + 1 < len(chain):
                    self._dispatch(index + 1, "send", raw=cmd["raw"], close=cmd.get("close", False),
                                   opened=cmd.get("opened", False))
                elif not getattr(self.ctx, "participates", lambda _: True)(item["lower"]):
                    service = {"ipv4": "datagram", "udp": "message", "tcp": "stream"}[item["lower"]]
                    self.ctx.transfer(port.id, service, cmd["raw"], opened=cmd.get("opened", False))
                elif not cmd["raw"]:
                    self.host.drop("extension_needs_stream")
                else:
                    self._send(port, item, cmd["raw"], peer, mac, local_port, peer_port)
            elif action == "up":
                if index:
                    if cmd.get("opened") and not chain[index - 1].get("openEvent"):
                        continue
                    self._dispatch(index - 1, "receive", raw=cmd["payload"], opened=cmd.get("opened", False))
                elif not initiator and number not in self.delivered and not cmd.get("opened"):
                    self.delivered.add(number)
                    self.ctx.emit("DELIVER", dict(dst=port.ip, ipBytes=None))

    def _send(self, port, item, raw, peer, mac, local_port, peer_port):
        lower, session = item["lower"], self.lab.session
        number, ttl, df = session["packet_id"], session["ttl"], session["df"]
        limit = {"udp": 1472, "ipv4": 1480, "ethernet": 1498, "wire": 2048}[lower]
        if len(raw) > limit:
            self.host.drop("extension_too_long")
            return
        if lower == "udp":
            self.host.send_udp(port, peer, number, ttl, df, (local_port, peer_port, raw))
        elif lower == "ipv4":
            target = self.host.next_hop(port, peer)
            if target:
                # Several outstanding segments can share a business trace.
                # Use distinct IP identifiers for their fragment queues.
                order = self.serial.get(number, 0)
                self.serial[number] = order + 1
                ip = Packet(port.ip, peer, number + (order % 1024) * 64, ttl, item["number"], raw, df)
                self.host.send_ip(port, target, ip)
        elif lower == "ethernet":
            body = len(raw).to_bytes(2) + raw
            services.send_ethernet(self.ctx, port.id, mac, port.mac, item["number"], body)
        else:
            self.ctx.send(port.id, raw)

    @property
    def carrier(self):
        return self._path()[-1]["lower"]

    def receive_service(self, raw, opened):
        self._dispatch(len(self._path()) - 1, "receive", raw=raw, opened=opened)

    def receive_wire(self, raw):
        if not self.lab.session or self._path()[-1]["lower"] != "wire":
            return False
        if self.ctx.node_id not in (self.lab.session["source"], self.lab.session["target"]):
            self.host.drop("extension_destination")
        else:
            self._dispatch(len(self._path()) - 1, "receive", raw=raw)
        return True

    def receive_ethernet(self, frame):
        if not self.lab.session:
            return False
        chain = self._path()
        carrier = chain[-1]
        if carrier["lower"] != "ethernet" or frame.ether_type != carrier["number"]:
            return False
        size = int.from_bytes(frame.payload[:2])
        if not 1 <= size <= len(frame.payload) - 2 or frame.src != self._peer()[2].lower():
            raise wire.FrameError("extension_frame")
        self._dispatch(len(chain) - 1, "receive", raw=frame.payload[2:size + 2])
        return True

    def receive_ip(self, port, ip):
        chain = self._path()
        carrier = chain[-1]
        _, peer, _, local_port, peer_port = self._peer()
        if ip.src != peer:
            raise wire.FrameError("extension_peer")
        if carrier["lower"] == "udp" and ip.protocol == 17:
            src, dst, data = services.decode_udp(self.ctx, port.id, ip)
            if (src, dst) != (peer_port, local_port):
                raise wire.FrameError("extension_port")
        elif carrier["lower"] == "ipv4" and ip.protocol == carrier["number"]:
            data = ip.data
        else:
            raise wire.FrameError("extension_carrier")
        self._dispatch(len(chain) - 1, "receive", raw=data)
