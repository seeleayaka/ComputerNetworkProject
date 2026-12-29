"""Application payloads and real wire messages, independent of the runner."""
from dataclasses import replace
from types import MappingProxyType

import pytest

from netsim.api import Port
from protocols import echo, rip, wire
from protocols.echo import Echo
from protocols.ip import Packet
from tests.protocols.test_devices import device

SRC, DST = "192.168.1.1", "192.168.1.2"
BODY = bytes.fromhex("007d7eff55")
UDP = MappingProxyType(dict(kind="udp", srcPort=12001, dstPort=5300, payload=BODY.hex()))


def test_udp_parameters_are_local_and_match_the_wire():
    custom = wire.datagram(SRC, DST, 2, 33, 64, False, traffic=UDP)
    assert custom[20:].hex() == "2ee114b4000d646e007d7eff55"
    assert wire.read_datagram(custom, DST, traffic=UDP) == (SRC, 2, 33)
    for changed in (dict(UDP, srcPort=12002), dict(UDP, dstPort=5301), None):
        with pytest.raises(wire.FrameError, match="udp_header"):
            wire.read_datagram(custom, DST, traffic=changed)
    with pytest.raises(wire.FrameError, match="udp_payload"):
        wire.read_datagram(custom, DST, traffic=dict(UDP, payload="007d7eff56"))
    generated = dict(kind="udp", srcPort=1, dstPort=65535)
    assert wire.udp_application(2, 5, generated) == (1, 65535, wire.application(2, 5))
    assert wire.udp_application(3, 5) == (40000, 9000, wire.application(3, 5))


@pytest.mark.parametrize("bad", ["0", "01234567", "00 7d7eff55", "0x7d7eff55", "007d7eff55aa"])
def test_explicit_udp_body_must_fit_exactly(bad):
    with pytest.raises(wire.FrameError, match="udp_payload"):
        wire.udp_application(1, 5, dict(UDP, payload=bad))


def test_echo_header_checksum_and_binary_payload():
    message = Echo(0x1234, 7, BODY)
    for kind, prefix in ((echo.REQUEST, "08001148"), (echo.REPLY, "00001948")):
        raw = bytes.fromhex(prefix + "12340007") + BODY
        assert message.encode(kind) == raw
        assert Echo.decode(raw) == (kind, message)
        for bad in (raw[:7], raw[:1] + b"\1" + raw[2:], raw[:-1] + b"\0"):
            with pytest.raises(wire.FrameError):
                Echo.decode(bad)
    assert not echo.is_echo(b"\x0b\x00") and not echo.is_echo(b"\x03\x04")


@pytest.mark.parametrize("size", [32, 33, 1500])
def test_echo_uses_original_packet_number_and_ip_size(size):
    message = Echo.request(3, size)
    assert message.fields("request") == dict(phase="request", identifier=3, sequence=3,
                                              payloadBytes=size - 28)
    assert len(message.encode(echo.REQUEST)) == len(message.encode(echo.REPLY)) == size - 20


def test_expired_icmp_error_cannot_trigger_another_error():
    port = Port("lan", "ethernet", True, "02:00:00:00:00:01", "192.168.1.254", 24)
    ctx, router = device("R", [port], "router", rip=rip.Program())
    original = Packet.parse(wire.datagram(SRC, DST, 1, 128, 1, False))
    error = replace(original.icmp(DST, 11, 0, None), ttl=1)
    router.on_frame("lan", wire.ethernet(port.mac, "02:00:00:00:00:02", wire.IPV4, error.encode()))
    assert ctx.events[-1] == ("DROP", dict(reason="ttl_expired"))
    assert not ctx.sent and not any(kind == "ICMP" for kind, _ in ctx.events)
