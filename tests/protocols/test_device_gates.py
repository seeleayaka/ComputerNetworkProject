"""Local protocol entry checks, independent of the runner's replay format."""
from types import SimpleNamespace

import pytest

pytest.importorskip("netsim.runner")

from netsim.api import Port, check_protocol
from netsim.api.testing import RecordingContext
from protocols import ppp, services, wire
from protocols.distance import response
from protocols.ip import Packet
from protocols.lan import Host
from protocols.router import Router
from protocols.switch import Switch


class Instrument:
    capture_builtins = True

    def __init__(self, ports, off=None, policies=None):
        self.local = RecordingContext("node", ports, policies=policies)
        self.off = off
        self.blocked = []
        self.observations = []

    def __getattr__(self, key):
        return getattr(self.local, key)

    def allow_protocol(self, protocol, role, *, port_id):
        assert port_id in self.ports
        if self.off == (protocol, role):
            self.blocked.append((protocol, role, port_id))
            return False
        return True

    def observe_builtin(self, protocol, role, callback, *, inputs, result, port_id):
        assert port_id in self.ports and "now_ms" not in inputs
        stub = SimpleNamespace(**{callback: lambda *args: result})
        assert check_protocol(stub, protocol, role, callback, **inputs, now_ms=self.now_ms) == result
        self.observations.append((protocol, role, callback, inputs, result))


LAN = Port("lan", "ethernet", True, "02:00:00:00:00:01", "192.168.1.1", 24)
WAN = Port("wan", "ppp", True, ip="10.0.0.1", bits=30)
PEER, MAC = "192.168.1.2", "02:00:00:00:00:02"


def test_disabled_bridge_and_rip_with_no_slot_never_learn():
    ctx = Instrument([LAN], ("bridge", "forward"))
    switch = Switch(ctx, {})
    switch.on_frame(LAN.id, wire.arp(MAC, PEER, LAN.ip))
    assert ctx.blocked == [("bridge", "forward", "lan")]
    assert not switch.fdb and not ctx.sent and not ctx.timers
    assert ctx.events == [("DROP", {"reason": "disabled_bridge_forward"})]

    ctx = Instrument([WAN], ("rip", "receive"))
    router = Router(ctx, {}, SimpleNamespace(period_ms=2000))
    router.on_start()
    packet = response("10.0.0.2", [dict(prefix="192.168.33.0/24", metric=1)])
    router.on_frame(WAN.id, ppp.encode(packet.encode()))
    assert ctx.blocked == [("rip", "receive", "wan")]
    assert list(router.routes) == ["10.0.0.0/30"]
    assert not ctx.sent and not any(k == "RIP_RX" for k, _ in ctx.events)
    assert ctx.observations[0][-1]["action"] == "skip"


def test_disabled_receive_does_not_start_reassembly_or_arp_learning():
    ctx = Instrument([LAN], ("ipv4", "receive"))
    host = Host(ctx, None)
    first = Packet(PEER, LAN.ip, 1, 64, 17, bytes(1480)).fragments(620)[0]
    host.on_frame(LAN.id, wire.ethernet(LAN.mac, MAC, wire.IPV4, first.encode()))
    assert not ctx.timers and not host.receiver.active
    assert ctx.events == [("DROP", {"reason": "disabled_ipv4_receive"})]
    ctx.off = ("arp", "responder")
    host.on_frame(LAN.id, wire.arp(MAC, PEER, LAN.ip))
    assert not host.cache and not ctx.sent and not ctx.timers
    ctx.off = ("arp", "initiator")
    host.on_send("data", 1, 3, PEER, 128, 64, False)
    assert not host.pending and not ctx.sent and not ctx.timers
    assert ctx.events[-1] == ("DROP", {"reason": "disabled_arp_initiator"})


@pytest.mark.parametrize("protocol,reason", [
    ("ethernet", "ethernet_length"), ("ppp", "ppp_fcs"), ("udp", "udp_header"),
])
def test_builtin_decode_failure_exposes_input_without_inventing_output(protocol, reason):
    ctx = Instrument([LAN, WAN])
    with pytest.raises(wire.FrameError, match=reason):
        if protocol == "ethernet":
            services.receive_ethernet(ctx, LAN.id, b"bad")
        elif protocol == "ppp":
            services.receive_ppp(ctx, WAN.id, bytes.fromhex("7eff03002100007e"))
        else:
            services.decode_udp(ctx, LAN.id, Packet(PEER, LAN.ip, 1, 64, 17, b"bad"))
    (name, role, callback, inputs, result), = ctx.observations
    assert (name, role, callback) == (protocol, "receive", "on_decode")
    assert inputs["raw"] and result["action"] == "drop" and result["reason"] == reason
    assert all(value is None for key, value in result.items() if key not in ("action", "reason"))
