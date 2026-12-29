"""Device selections and measured bytes through the real scheduler and wire."""
from collections import Counter

import pytest

from netsim.api import Registry

if not hasattr(Registry, "support_device_roles"):
    pytest.skip("requires A's device-role runner", allow_module_level=True)

from protocols import ppp, wire
from protocols.distance import GROUP, parse_response
from protocols.ip import Packet
from scenarios.device_roles import builtin_pair, mixed_lan, rip_pair
from tests.protocols.test_roles import events, hooks, load, run


def node(project, name):
    return next(n for n in project["nodes"] if n["id"] == name)


def stopped(result):
    return [(e["nodeId"], e["portId"], e["data"]["protocol"], e["data"]["role"])
            for e in events(result, "PROTOCOL_OFF")]


def frames(result):
    return [(e["nodeId"], e["portId"], e["tMs"], e["data"]["frameHex"])
            for e in events(result, "TX")]


def test_native_pair_records_real_arp_and_udp_without_a_library():
    p = load("roles-builtin")
    assert p == builtin_pair() and "protocols" not in p
    result = run(p)
    calls = events(result, "PROTOCOL")
    assert calls and all(e["data"]["builtin"] and e["data"]["programId"] is None for e in calls)
    assert all(e["data"]["inputs"]["now_ms"] == e["tMs"] for e in calls)
    assert not stopped(result) and not result.get("deviceRoles")
    assert [e["data"]["callback"] for e in hooks(result, "arp")] == [
        "on_resolve", "on_request", "on_reply"]
    raw = [frame for _, _, _, frame in frames(result)]
    assert len(raw) == 3
    assert [e["data"]["outputs"]["raw"] for e in hooks(result, "ethernet", "send")] == raw
    assert [e["data"]["inputs"]["raw"] for e in hooks(result, "ethernet", "receive")] == raw
    frame = wire.read_ethernet(bytes.fromhex(raw[-1]))
    ip = Packet.parse(frame.payload)
    send, receive = hooks(result, "ipv4")
    assert send["data"]["outputs"]["packets"] == [ip.encode().hex()]
    assert receive["data"]["outputs"]["payload"] == ip.data.hex()
    send, receive = hooks(result, "udp")
    assert send["data"]["outputs"]["raw"] == receive["data"]["inputs"]["raw"] == ip.data.hex()
    assert receive["data"]["outputs"]["payload"] == wire.application(1, 100).hex()
    assert result["metrics"]["delivered"] == 1
    del p["settings"]["captureBuiltins"]
    unmeasured = run(p)
    assert not events(unmeasured, "PROTOCOL") and not unmeasured.get("captureBuiltins")
    assert frames(result) == frames(unmeasured) and result["metrics"] == unmeasured["metrics"]


def test_only_one_udp_receiver_is_disabled_and_inheritance_is_reversible():
    p = load("roles-lan")
    assert p == mixed_lan()
    normal = run(p)
    assert normal["metrics"]["delivered"] == 4
    assert [e["data"]["programId"] for e in hooks(normal, "udp", "receive")] == [
        "std-udp", "count-udp-v2", "std-udp", "count-udp-v2"]
    selected = node(p, "B")["protocolRoles"]["udp"]
    selected["receive"] = None
    assert p == mixed_lan(disable=True)
    off = run(p)
    assert stopped(off) == [("B", "eth0", "udp", "receive")] * 2
    assert [e["nodeId"] for e in events(off, "DELIVER")] == ["C", "C"]
    assert [e["data"]["reason"] for e in events(off, "LOST")] == ["disabled_udp_receive"] * 2
    assert frames(off) == frames(normal)
    assert [e["data"]["reason"] for e in hooks(off, "udp", "receive")] == [
        "本机已接收 1 报", "本机已接收 2 报"]
    del selected["receive"]
    restored = run(p)
    assert not stopped(restored) and restored["metrics"] == normal["metrics"]
    assert all(e["data"]["builtin"] for e in hooks(restored, "udp", "receive") if e["nodeId"] == "B")


@pytest.mark.parametrize("disable", [False, True])
def test_rip_without_business_flows_learns_from_real_periodic_frames(disable):
    p = load("roles-rip")
    if disable:
        node(p, "R2")["protocolRoles"]["rip"]["receive"] = None
    assert p == rip_pair(disable=disable)
    assert not p["flows"] and not p["actions"] and p["settings"]["warmupMs"] == 0
    result = run(p)
    assert result["metrics"]["sent"] == 0
    assert not any(events(result, k) for k in ("SEND", "DELIVER", "LOST", "ARP"))
    tx, rx = events(result, "TX"), events(result, "RX")
    assert len(tx) == len(rx) == (5 if disable else 6)
    assert {e["parentSeq"] for e in rx} == {e["seq"] for e in tx}
    assert stopped(result) == ([("R2", "wan", "rip", "receive")] * 3 if disable else [])

    # These are ordinary PPP frames. Recover the announcement independently
    # and compare every actual handoff, including the disabled receiver's UDP.
    sent = Counter()
    for event in tx:
        who, raw = event["nodeId"], event["data"]["frameHex"]
        assert event["portId"] == "wan" and event["data"]["medium"] == "ppp"
        peer = "R2" if who == "R1" else "R1"
        packet = Packet.parse(ppp.decode(bytes.fromhex(raw)))
        assert (packet.dst, packet.ttl, packet.protocol) == (GROUP, 1, 17)
        assert wire.read_udp(packet.src, GROUP, packet.data)[:2] == (520, 520)
        assert parse_response(packet)
        sent[who, "ppp", "send", raw] += 1
        sent[peer, "ppp", "receive", raw] += 1
        sent[who, "ipv4", "send", packet.encode().hex()] += 1
        sent[peer, "ipv4", "receive", packet.data.hex()] += 1
        sent[who, "udp", "send", packet.data.hex()] += 1
        sent[peer, "udp", "receive", packet.data.hex()] += 1
        sent[who, "rip", "send", packet.data[8:].hex()] += 1
    measured = Counter()
    for e in events(result, "PROTOCOL"):
        data = e["data"]
        protocol, role = data["protocol"], data["role"]
        if protocol in ("rip", "line"):
            continue
        assert data["builtin"] and e["portId"] == "wan"
        if protocol == "ipv4":
            value = data["outputs"]["packets"][0] if role == "send" else data["outputs"]["payload"]
        else:
            value = data["outputs" if role == "send" else "inputs"]["raw"]
        measured[e["nodeId"], protocol, role, value] += 1
    for e in events(result, "RIP_TX"):
        measured[e["nodeId"], "rip", "send", e["data"]["payloadHex"]] += 1
    assert measured == sent

    outgoing = hooks(result, "rip", "send")
    assert len(outgoing) == len(tx)
    assert {e["nodeId"] for e in outgoing if e["tMs"] == 2000} == {"R1", "R2"}
    for e in outgoing:
        data = e["data"]
        assert data["inputs"]["egress"] == e["portId"] == "wan"
        if e["nodeId"] == "R1":
            assert data["programId"] == "std-rip-send" and not data.get("builtin")
        else:
            assert data["builtin"] and data["programId"] is None
    learned = {"R1": "192.168.20.0/24"}
    if not disable:
        learned["R2"] = "192.168.10.0/24"
    installs = [e for e in events(result, "ROUTE") if e["data"]["before"] is None
                and not e["data"]["after"]["direct"]]
    assert {e["nodeId"]: e["data"]["prefix"] for e in installs} == learned
    assert all(e["tMs"] == 52 and e["data"]["after"]["metric"] == 2 for e in installs)
    assert {e["nodeId"] for e in events(result, "RIP_RX")} == set(learned)
    for e in events(result, "RIP_RX"):
        for row in e["data"]["entries"]:
            assert row["programId"] == "std-rip-receive"
            assert row["inputs"]["entry"] == dict(prefix=row["prefix"], metric=row["advertised"])
    if disable:
        assert {e["data"]["prefix"] for e in events(result, "ROUTE") if e["nodeId"] == "R2"} == {
            "10.0.12.0/30", "192.168.20.0/24"}
