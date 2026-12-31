"""Per-interface ARP and LAN transmission shared by hosts and routers."""
from ipaddress import IPv4Network

from . import dns, echo, internet, services, wire
from .ip import Packet
from .reassembly import Receiver
from .extended import Extended


class Endpoint:
    def __init__(self, ctx, settings):
        self.ctx = ctx
        self.settings = settings
        self.arp_options = getattr(ctx, "configuration", {}).get("arp", {})
        self.cache = {}
        self.pending = {}
        self.retries = {}
        self.delivered = set()
        self.receiver = Receiver(ctx)
        self.extended = None
        if services.EXPLICIT:
            ctx.use_explicit_arp()

    def drop(self, reason):
        self.ctx.emit("DROP", {"reason": reason})

    def patch(self, name, table):
        return [{"path": f"/nodes/{self.ctx.node_id}/{name}",
                 "value": [table[k] for k in sorted(table)]}]

    def arp_event(self, port, ip, op, outcome):
        self.ctx.emit("ARP", dict(portId=port.id, targetIp=ip, op=op, outcome=outcome,
                                  patch=self.patch("arp", self.cache)))

    def clear_arp(self, port_id, target_ip):
        """Clear learned entries only. Existing queries still await live replies."""
        for key in sorted(self.cache):
            row = self.cache[key]
            if row["portId"] == port_id and target_ip in (None, row["ip"]):
                self.ctx.cancel("expire:" + key)
                del self.cache[key]
                self.arp_event(self.ctx.ports[port_id], row["ip"], "flush", "manual")

    def transmit(self, port, target, packet=None, *, query=False):
        if port.ip is None:
            self.drop("missing_ipv4")
            return
        if not port.up:
            self.drop("link_down")
            return
        if not getattr(self.ctx, "participates", lambda _: True)(port.medium):
            self.ctx.transfer(port.id, "network", packet, target=target)
            return
        if port.medium == "ppp":
            services.send_ppp(self.ctx, port.id, packet)
            return
        if not getattr(self.ctx, "participates", lambda _: True)("arp"):
            mac = self.ctx.neighbor(port.id, target)
            if mac and packet:
                services.send_ethernet(self.ctx, port.id, mac, port.mac, wire.IPV4, packet)
            return
        key = f"{port.id}:{target}"
        if "arp" in getattr(self.ctx, "suspended", {}):
            services.enabled(self.ctx, "arp", "initiator", port.id)
            return
        if key in self.cache and not query:
            self.arp_event(port, target, "lookup", "hit")
            if packet:
                services.send_ethernet(self.ctx, port.id, self.cache[key]["mac"], port.mac,
                                       wire.IPV4, packet)
            return
        first = key not in self.pending
        if first and not services.enabled(self.ctx, "arp", "initiator", port.id):
            return
        queue = self.pending.setdefault(key, [])
        if packet:
            queue.append((self.ctx.capture(), packet))
        if not first:
            self.arp_event(port, target, "lookup", "waiting")
            return
        self.retries[key] = self.arp_options.get("retries", 0)
        self.request_arp(port, target, key, query)

    def request_arp(self, port, target, key, query=False):
        self.ctx.after("wait:" + key, self.arp_options.get("timeoutMs", 1500))
        # ARP emits a control trace. Keep sibling fragments on the original
        # SPLIT trace even when the first transmission needs address resolution.
        with self.ctx.resume(self.ctx.capture()):
            inputs = dict(local_ip=port.ip, target_ip=target)
            choice = services.decide(self.ctx, "arp", "initiator", "on_resolve",
                                     port_id=port.id, **inputs)
            if choice is None:
                services.observe(self.ctx, "arp", "initiator", "on_resolve", port.id, inputs,
                                 action="request", reason="主动查询" if query else "缓存未命中，广播查询下一跳")
            elif choice["action"] == "skip":
                self.arp_event(port, target, "request", "skipped")
                return
            self.arp_event(port, target, "request", "sent")
            services.send_ethernet(self.ctx, port.id, wire.BROADCAST, port.mac, wire.ARP,
                                   wire.arp_payload(port.mac, port.ip, target))

    def receive_arp(self, port, frame):
        op, sender, target = wire.read_arp(frame)
        if target != port.ip or (op == "reply" and frame.dst != port.mac.lower()):
            self.arp_event(port, target, op, "ignored")
            return
        role, callback = ("responder", "on_request") if op == "request" else ("initiator", "on_reply")
        if not services.allowed(self.ctx, "arp", role, port.id):
            return
        inputs = dict(local_ip=port.ip, sender_ip=sender, sender_mac=frame.src)
        choice = services.decide(self.ctx, "arp", role, callback, port_id=port.id, **inputs)
        if choice is None:
            services.observe(self.ctx, "arp", role, callback, port.id, inputs,
                             action="reply" if op == "request" else "accept", reason="目标为本机")
        elif choice["action"] == "ignore":
            self.ctx.emit("ARP", dict(op=op, targetIp=target, portId=port.id, outcome="ignored"))
            return
        key = f"{port.id}:{sender}"
        lifetime = self.arp_options.get("ageMs", 60000)
        self.cache[key] = dict(ip=sender, mac=frame.src, portId=port.id,
                               expiresMs=self.ctx.now_ms + lifetime)
        self.ctx.after("expire:" + key, lifetime)
        self.arp_event(port, target, op, "learned")
        if op == "request":
            self.arp_event(port, sender, "reply", "sent")
            services.send_ethernet(self.ctx, port.id, frame.src, port.mac, wire.ARP,
                                   wire.arp_payload(port.mac, port.ip, sender, frame.src))
        self.ctx.cancel("wait:" + key)
        self.retries.pop(key, None)
        for handle, packet in self.pending.pop(key, []):
            with self.ctx.resume(handle):
                services.send_ethernet(self.ctx, port.id, frame.src, port.mac, wire.IPV4, packet)

    def on_frame(self, port_id, raw):
        port = self.ctx.ports[port_id]
        try:
            if self.extended and self.extended.receive_wire(raw):
                return
            if port.medium == "ppp":
                if port.ip is None:
                    self.drop("missing_ipv4")
                    return
                self.receive_ip(port, services.receive_ppp(self.ctx, port_id, raw))
                return
            frame = services.receive_ethernet(self.ctx, port_id, raw)
            if frame.dst not in (port.mac.lower(), wire.BROADCAST):
                raise wire.FrameError("mac_filter")
            if frame.ether_type == wire.ARP:
                self.receive_arp(port, frame)
            elif frame.ether_type == wire.IPV4:
                if port.ip is None:
                    self.drop("missing_ipv4")
                    return
                self.receive_ip(port, frame.payload)
            elif self.extended and self.extended.receive_ethernet(frame):
                return
            else:
                self.drop("unsupported_ethertype")
        except wire.FrameError as exc:
            self.drop(str(exc))

    def on_timer(self, key):
        if key.startswith("reasm:"):
            self.receiver.expire(key)
            return
        op, pid, ip = key.split(":")
        token = f"{pid}:{ip}"
        port = self.ctx.ports[pid]
        if op == "wait":
            if self.retries.get(token, 0) and services.allowed(self.ctx, "arp", "initiator", pid):
                self.retries[token] -= 1
                self.arp_event(port, ip, "lookup", "retry")
                self.request_arp(port, ip, token, True)
                return
            self.retries.pop(token, None)
            self.arp_event(port, ip, "lookup", "timeout")
            for handle, _ in self.pending.pop(token, []):
                with self.ctx.resume(handle):
                    self.drop("arp_timeout")
        elif op == "expire" and self.cache.pop(token, None):
            self.arp_event(port, ip, "expire", "removed")

    def on_link(self, port_id, up):
        if up:
            return
        for key in sorted(self.cache.keys() | self.pending.keys()):
            pid, ip = key.split(":")
            if pid != port_id:
                continue
            self.ctx.cancel("expire:" + key)
            self.ctx.cancel("wait:" + key)
            self.retries.pop(key, None)
            self.cache.pop(key, None)
            self.arp_event(self.ctx.ports[pid], ip, "flush", "link_down")
            for handle, _ in self.pending.pop(key, []):
                with self.ctx.resume(handle):
                    self.drop("link_down")

    def select_target(self, port, dst_ip, direct):
        return (dst_ip if direct else port.gateway), "no_gateway"

    def next_hop(self, port, dst_ip):
        local = IPv4Network((port.ip, port.bits), strict=False)
        remote = IPv4Network((dst_ip, port.bits), strict=False)
        target, reason = self.select_target(port, dst_ip, local == remote)
        manual = getattr(self.ctx, "destination_mac", None)
        self.ctx.emit("SUBNET", dict(ip=port.ip, mask=str(local.netmask),
                                     localNet=str(local.network_address),
                                     targetNet=str(remote.network_address), nextHop=None if manual else target))
        if not target and not manual:
            self.drop(reason)
            return
        if not port.up:
            self.drop("link_down")
            return
        return dst_ip if manual else target

    def send_application(self, port, packet_id, dst_ip, ip_bytes, ttl, df, traffic):
        if traffic is not None and traffic["kind"] == "ipv4":
            target = self.next_hop(port, dst_ip)
            if target:
                payload = bytes.fromhex(traffic["payload"]) if "payload" in traffic else bytes(ip_bytes - 20)
                self.send_ip(port, target, Packet(port.ip, dst_ip, packet_id, ttl, traffic["protocol"], payload, df))
            return
        args = wire.udp_application(packet_id, ip_bytes - 28, traffic)
        self.send_udp(port, dst_ip, packet_id, ttl, df, args)

    def send_udp(self, port, dst_ip, packet_id, ttl, df, args):
        uses = getattr(self.ctx, "participates", lambda _: True)
        if not uses("udp"):
            self.ctx.transfer(port.id, "message", args[2])
            return
        if not uses("ipv4"):
            raw = services.encode_udp(self.ctx, port.id, port.ip, dst_ip, *args)
            if raw is not None:
                self.ctx.transfer(port.id, "datagram", raw)
            return
        target = self.next_hop(port, dst_ip)
        if not target:
            return
        udp = services.encode_udp(self.ctx, port.id, port.ip, dst_ip, *args)
        if udp is not None:
            self.send_ip(port, target, Packet(port.ip, dst_ip, packet_id, ttl, 17, udp, df))

    def send_ip(self, port, target, packet):
        if not services.enabled(self.ctx, "ipv4", "send", port.id):
            return
        action, parts = internet.outgoing(self.ctx, packet, port)
        if action == "drop":
            self.drop("ipv4_send_drop")
            return
        if action == "need_fragment":
            self.drop("df_mtu" if packet.df else "need_fragment")
            return
        mac = getattr(self.ctx, "destination_mac", None)
        if len(parts) > 1:
            self.ctx.emit("SPLIT", dict(ingress=port.id, egress=port.id, mtu=port.mtu,
                                        route=None if mac else self.source_route(port, target, packet),
                                        headerIn=packet.fields(), headersOut=[part.fields() for part in parts]))
        for part in parts:
            if mac:
                services.send_ethernet(self.ctx, port.id, mac, port.mac, wire.IPV4, part.encode())
            else:
                self.transmit(port, target, part.encode())

    def source_route(self, port, target, packet):
        # Source fragmentation (including replies) does not consume an IP hop.
        local = IPv4Network((port.ip, port.bits), strict=False)
        direct = local == IPv4Network((packet.dst, port.bits), strict=False)
        return dict(prefix=str(local) if direct else "0.0.0.0/0",
                    metric=1, via=None if direct else target,
                    portId=port.id, direct=direct, updatedMs=self.ctx.now_ms)

    def deliver_application(self, port, ip, traffic):
        if traffic is not None and traffic["kind"] == "ipv4":
            if ip.protocol != traffic["protocol"] or ("payload" in traffic and ip.data != bytes.fromhex(traffic["payload"])):
                raise wire.FrameError("ipv4_payload")
        elif ip.protocol == 17:
            udp = services.decode_udp(self.ctx, port.id, ip)
            wire.check_application(ip.ident, *udp, traffic=traffic)
        else:
            raise wire.FrameError("unsupported_ipv4")
        self.deliver(ip)

    def deliver(self, ip, request=None):
        if (ip.src, ip.ident) in self.delivered:
            self.drop("duplicate")
            return False
        self.delivered.add((ip.src, ip.ident))
        if request is not None:
            self.ctx.emit("ECHO", request.fields("received"))
        self.ctx.emit("DELIVER", dict(dst=ip.dst, ipBytes=len(ip.data) + 20))
        return True


class Host(Endpoint):
    def __init__(self, ctx, settings):
        super().__init__(ctx, settings)
        self.pid, = ctx.ports
        self.echo_requests = {}
        self.dns_requests = {}
        if getattr(ctx, "extensions", None):
            self.extended = Extended(self)

    def on_start(self):
        if (not self.settings.cold_arp and self.ctx.ports[self.pid].gateway
                and getattr(self.ctx, "participates", lambda _: True)("arp")):
            if self.ctx.now_ms < -1650:
                self.ctx.after("warm", -1650 - self.ctx.now_ms)
            else:
                self.on_timer("warm")

    def on_timer(self, key):
        if key.startswith("ext:") and self.extended:
            self.extended.timer(key)
        elif key == "warm":
            port = self.ctx.ports[self.pid]
            self.transmit(port, port.gateway)
        else:
            super().on_timer(key)

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        port = self.ctx.ports[self.pid]
        traffic = getattr(self.ctx, "traffic", None)
        if traffic is None or traffic["kind"] in ("ipv4", "udp"):
            self.send_application(port, packet_id, dst_ip, ip_bytes, ttl, df, traffic)
            return
        if traffic is not None and traffic["kind"] == "extension":
            self.extended.initiate()
            return
        if traffic is not None and traffic["kind"] == "echo":
            message = echo.Echo.request(packet_id, ip_bytes)
            # Only this host knows which peer and payload can complete the exchange.
            self.echo_requests[packet_id] = dst_ip, message
            self.ctx.emit("ECHO", message.fields("request"))
            self.send_echo(port, dst_ip, message, echo.REQUEST, ttl, df)
            return
        if traffic is not None and traffic["kind"] == "dns":
            question = dns.Question(traffic["name"], packet_id)
            raw = dns.initiate(self.ctx, port.id, question)
            if raw is None:
                return
            self.dns_requests[packet_id] = dst_ip, question
            args = (question.client_port, dns.PORT, raw)
            self.send_udp(port, dst_ip, packet_id, ttl, df, args)

    def send_echo(self, port, dst_ip, message, kind, ttl, df):
        raw = message.encode(kind)
        role, callback, inputs = (
            ("initiator", "on_echo_request", dict(txid=message.identifier, payload=message.payload))
            if kind == echo.REQUEST else ("responder", "on_echo_reply", dict(raw=message.encode(echo.REQUEST))))
        if not services.enabled(self.ctx, "icmp", role, port.id):
            return
        if hasattr(self.ctx, "decide"):
            choice = self.ctx.decide("icmp", role, callback, port_id=port.id, **inputs)
            if choice is not None:
                if choice["action"] == "drop":
                    self.drop("icmp_echo_" + role + "_drop")
                    return
                raw = choice["raw"]
                if len(raw) != len(message.payload) + 8:
                    self.drop("echo_length")
                    return
            elif getattr(self.ctx, "layer_experiment", False):
                self.ctx.observe_builtin("icmp", role, callback, port_id=port.id, inputs=inputs,
                                         result=dict(action="send", raw=raw, reason="回显请求" if kind == echo.REQUEST else "回显应答"))
        target = self.next_hop(port, dst_ip)
        if target:
            packet = Packet(port.ip, dst_ip, message.identifier, ttl, 1, raw, df)
            self.send_ip(port, target, packet)

    def receive_ip(self, port, packet):
        ip = Packet.parse(packet)
        if ip.dst != port.ip:
            self.drop("ipv4_destination")
            return
        ip = self.receiver.receive(ip, port.id)
        if ip is None:
            return
        traffic = getattr(self.ctx, "traffic", None)
        if ip.protocol == 1:
            if not echo.is_echo(ip.data):
                internet.receive_error(self.ctx, port, ip)
                return
            kind, message = echo.Echo.decode(ip.data)
            if (message.identifier != ip.ident or message.sequence != ip.ident
                    or not 4 <= len(message.payload) <= 1472):
                raise wire.FrameError("echo_header")
            if kind == echo.REPLY:
                if self.echo_requests.get(ip.ident) != (ip.src, message):
                    raise wire.FrameError("echo_unmatched")
                del self.echo_requests[ip.ident]
                self.ctx.emit("ECHO", message.fields("returned"))
                return
            if traffic is None or traffic["kind"] != "echo":
                raise wire.FrameError("traffic_kind")
            if not self.deliver(ip, message):
                return
            if not traffic["reply"]:
                self.ctx.emit("ECHO", message.fields("ignored"))
                return
            self.ctx.emit("ECHO", message.fields("reply"))
            self.send_echo(port, ip.src, message, echo.REPLY, ttl=64, df=False)
        elif traffic is not None and traffic["kind"] == "extension":
            self.extended.receive_ip(port, ip)
        elif ip.protocol == 17 and traffic is not None and traffic["kind"] == "dns":
            self.receive_dns(port, ip.src, ip.ident, traffic, *services.decode_udp(self.ctx, port.id, ip))
        else:
            self.deliver_application(port, ip, traffic)

    def receive_dns(self, port, peer, number, traffic, src, dst, raw):
        question = dns.Question(traffic["name"], number)
        if src == dns.PORT:
            if (dst != question.client_port
                    or self.dns_requests.get(number) != (peer, question)):
                raise wire.FrameError("dns_unmatched")
            address = question.read_answer(raw)
            if address != traffic["answerIp"]:
                raise wire.FrameError("dns_answer")
            del self.dns_requests[number]
            dns.complete(self.ctx, port.id, question, raw, address)
            return
        if (src, dst) != (question.client_port, dns.PORT) or raw != question.query():
            raise wire.FrameError("dns_query")
        if (peer, number) in self.delivered:
            raise wire.FrameError("duplicate")
        if not services.enabled(self.ctx, "dns", "responder", port.id):
            return
        self.ctx.emit("DNS", question.event("received", raw))
        answer = dns.respond(self.ctx, port.id, question, raw, traffic["answerIp"])
        self.delivered.add((peer, number))
        self.ctx.emit("DELIVER", dict(dst=port.ip, ipBytes=len(raw) + 28))
        if answer is None:
            self.ctx.emit("DNS", question.event("ignored", raw))
            return
        self.ctx.emit("DNS", question.event("reply", answer, question.read_answer(answer)))
        self.send_udp(port, peer, number, 64, False, (dns.PORT, src, answer))
