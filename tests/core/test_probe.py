"""Isolated checks of the LAN probe through the public DeviceContext."""

import json
from pathlib import Path
from unittest.mock import Mock

import pytest

from netsim.api import BadDecision, Port
from netsim.api.testing import RecordingContext
from netsim.runner import probe_frames as wire
from netsim.runner.probe import probe_registry

SRC = "02:00:00:00:00:14"
DST = "02:00:00:00:00:0a"
SRC_IP = "192.168.1.20"
DST_IP = "192.168.1.10"


class TracedContext(RecordingContext):
    def __init__(self, *args):
        super().__init__(*args)
        self.sent_traces = []
        self.drop_traces = []

    def send(self, port_id, raw):
        super().send(port_id, raw)
        self.sent_traces.append(self.capture())

    def emit(self, kind, data):
        super().emit(kind, data)
        if kind == "DROP":
            self.drop_traces.append(self.capture())


def host(mac=SRC, ip=SRC_IP, mtu=1500):
    port = Port("nic", "ethernet", True, mac, ip, 24, mtu=mtu)
    ctx = TracedContext("Host", [port])
    return ctx, probe_registry().build("host", ctx, {})


def test_hosts_emit_actual_v1_reference_bytes_and_learn_on_request_and_reply():
    fixture = Path(__file__).resolve().parents[2] / "contracts/v1/examples/run.completed.json"
    events = json.loads(fixture.read_text(encoding="utf-8"))["payload"]["events"]
    expected = [bytes.fromhex(e["data"]["frameHex"]) for e in events
                if e["kind"] == "TX" and e["nodeId"] in ("A", "B")]
    sender, src = host()
    receiver, dst = host(DST, DST_IP)
    src.on_send("first", 1, 1, DST_IP, 128, 64, False)
    dst.on_frame("nic", sender.sent[0][1])
    src.on_frame("nic", receiver.sent[0][1])
    dst.on_frame("nic", sender.sent[1][1])
    dst.on_send("second", 1, 2, SRC_IP, 128, 64, False)
    src.on_frame("nic", receiver.sent[1][1])
    assert [sender.sent[0][1], receiver.sent[0][1], sender.sent[1][1], receiver.sent[1][1]] == expected
    assert [data["outcome"] for kind, data in receiver.events if kind == "ARP"] == [
        "learned", "sent", "hit",
    ]
    assert [data for k, data in sender.events if k == "DELIVER"] == [dict(dst=SRC_IP, ipBytes=128)]
    assert [data for k, data in receiver.events if k == "DELIVER"] == [dict(dst=DST_IP, ipBytes=128)]


@pytest.mark.parametrize("answer", [True, False])
def test_one_arp_request_for_two_datagrams_keeps_independent_traces(answer):
    ctx, stack = host()
    first = ctx.capture()
    stack.on_send("f", 1, 1, DST_IP, 32, 1, False)
    ctx.advance_to(10)
    ctx.start_trace()
    second = ctx.capture()
    stack.on_send("f", 2, 2, DST_IP, 99, 5, True)
    assert ctx.timers == {"arp:wait:" + DST_IP: 1500}
    assert len(ctx.sent) == 1
    ctx.start_trace()
    callback = ctx.capture()
    if answer:
        ctx.advance_to(20)
        stack.on_frame("nic", wire.arp(DST, DST_IP, SRC_IP, SRC))
        assert ctx.timers == {"arp:expire:" + DST_IP: 60_020}
        assert ctx.sent_traces[1:] == [first, second]
        assert [wire.read_datagram(raw[14:-4], DST_IP) for _, raw in ctx.sent[1:]] == [
            (SRC_IP, 1, 32), (SRC_IP, 2, 99),
        ]
        ctx.advance_to(60_020)
        stack.on_timer("arp:expire:" + DST_IP)
        assert ctx.events[-1][1]["patch"][0]["value"] == []
        stack.on_send("f", 3, 3, DST_IP, 1500, 64, True)
        assert wire.read_ethernet(ctx.sent[-1][1]).ether_type == wire.ARP
    else:
        ctx.advance_to(1500)
        stack.on_timer("arp:wait:" + DST_IP)
        assert ctx.drop_traces == [first, second]
        assert [d["reason"] for k, d in ctx.events if k == "DROP"] == ["arp_timeout"] * 2
        stack.on_frame("nic", wire.arp(DST, DST_IP, SRC_IP, SRC))
        assert len(ctx.sent) == 1  # A late reply cannot resurrect expired datagrams.
    assert ctx.capture() is callback


def test_host_filters_foreign_frames_and_out_of_scope_traffic():
    ctx, stack = host(mtu=68)
    stack.on_frame("nic", wire.arp(DST, DST_IP, "192.168.1.33"))
    assert ctx.events[-1][1]["outcome"] == "ignored" and not ctx.timers
    stack.on_frame("nic", wire.arp(SRC, SRC_IP, DST_IP, DST))
    stack.on_send("f", 1, 1, DST_IP, 69, 64, False)
    stack.on_send("f", 2, 2, "192.168.2.1", 68, 64, False)
    assert [d["reason"] for k, d in ctx.events if k == "DROP"] == [
        "mac_filter", "probe_mtu_exceeded", "probe_off_subnet",
    ]
    assert not ctx.sent


@pytest.mark.parametrize("size", [32, 33, 46, 47, 1499, 1500])
def test_udp_odd_lengths_padding_df_and_duplicate_suppression(size):
    ctx, stack = host(DST, DST_IP)
    packet = wire.datagram(SRC_IP, DST_IP, 5, size, 3, True)
    raw = wire.ethernet(DST, SRC, wire.IPV4, packet)
    assert packet[6:9] == b"\x40\x00\x03" and len(raw) == max(64, size + 18)
    for _ in range(2):
        stack.on_frame("nic", raw)
    assert ctx.events == [
        ("DELIVER", {"dst": DST_IP, "ipBytes": size}), ("DROP", {"reason": "duplicate"}),
    ]


def test_host_rejects_corruption_at_each_layer():
    ctx, stack = host(DST, DST_IP)
    packet = wire.datagram(SRC_IP, DST_IP, 5, 128, 64, False)
    for offset in (10, 36):
        bad = bytearray(packet)
        bad[offset] ^= 1
        stack.on_frame("nic", wire.ethernet(DST, SRC, wire.IPV4, bytes(bad)))
    # Swapping complete words preserves the UDP sum but changes application bytes.
    shuffled = packet[:32] + packet[34:36] + packet[32:34] + packet[36:]
    stack.on_frame("nic", wire.ethernet(DST, SRC, wire.IPV4, shuffled))
    assert ctx.events == [("DROP", {"reason": code})
                          for code in ("ipv4_checksum", "udp_checksum", "udp_payload")]


def test_switch_checks_fcs_before_program_and_forgets_only_affected_rows():
    ctx = RecordingContext("Bridge", [Port(p, "ethernet", True) for p in ("y", "x", "z")])
    policy = Mock()
    sw = probe_registry().build("switch", ctx, {"bridge": policy})
    raw = wire.arp(SRC, SRC_IP, DST_IP)
    sw.on_frame("x", raw[:-1] + bytes([raw[-1] ^ 1]))
    assert ctx.events == [("DROP", {"reason": "ethernet_fcs"})]
    policy.on_frame.assert_not_called()
    policy.on_frame.return_value = dict(learn=True, outputs=["y", "z"], reason="flood")
    sw.on_frame("x", raw)
    assert policy.on_frame.call_args.args[2:4] == (("x", "y", "z"), {})
    assert ctx.sent == [("y", raw), ("z", raw)]
    assert ctx.timers == {"fdb:" + SRC: 300_000}
    ctx.advance_to(8)
    policy.on_frame.return_value = dict(learn=True, outputs=["x"], reason="unicast")
    sw.on_frame("y", wire.arp(DST, DST_IP, SRC_IP, SRC))
    assert policy.on_frame.call_args.args[3] == {SRC: "x"}
    ctx.set_link("x", False)
    sw.on_link("x", False)
    assert ctx.timers == {"fdb:" + DST: 300_008}
    assert ctx.events[-1][1]["patch"][0]["value"] == [dict(mac=DST, portId="y", learnedMs=8)]
    sw.on_timer("fdb:" + DST)
    assert ctx.events[-1][1]["patch"][0]["value"] == []
    with pytest.raises(BadDecision):  # A policy cannot write to the offline port.
        sw.on_frame("y", raw)
