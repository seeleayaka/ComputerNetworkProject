"""Device selections and measured bytes through the real scheduler and wire."""
from collections import Counter

import pytest

from netsim.api import Registry

if not hasattr(Registry, "support_device_roles"):
    pytest.skip("requires A's device-role runner", allow_module_level=True)

from netsim.extract import extract
from netsim.runner.roles import trial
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


@pytest.mark.parametrize("device,protocol,role,tx,cause", [
    ("A", "ethernet", "send", 0, "arp_timeout"),
    ("B", "ethernet", "receive", 1, "arp_timeout"),
    ("A", "arp", "initiator", 0, "disabled_arp_initiator"),
    ("B", "arp", "responder", 1, "arp_timeout"),
    ("A", "ipv4", "send", 0, "disabled_ipv4_send"),
    ("B", "ipv4", "receive", 3, "disabled_ipv4_receive"),
    ("A", "udp", "send", 0, "disabled_udp_send"),
    ("B", "udp", "receive", 3, "disabled_udp_receive"),
])
def test_host_gates_stop_before_callback_and_preserve_arp_waits(device, protocol, role, tx, cause):
    p = builtin_pair()
    node(p, device)["protocolRoles"] = {protocol: {role: None}}
    r = run(p)
    assert stopped(r) == [(device, "eth0", protocol, role)]
    assert not any(e["nodeId"] == device for e in hooks(r, protocol, role))
    assert len(frames(r)) == tx and not events(r, "DELIVER")
    assert [e["data"]["reason"] for e in events(r, "LOST")] == [cause]
    if cause == "arp_timeout":
        assert any(e["tMs"] == 1500 and e["data"]["reason"] == cause for e in events(r, "DROP"))


@pytest.mark.parametrize("protocol,role", [
    ("ppp", "send"), ("ppp", "receive"), ("rip", "send"),
    ("udp", "send"), ("udp", "receive"), ("ipv4", "send"), ("ipv4", "receive"),
])
def test_router_local_services_suppress_only_one_rip_direction(protocol, role):
    p = rip_pair()
    node(p, "R2")["protocolRoles"].setdefault(protocol, {})[role] = None
    r = run(p)
    assert stopped(r) == [("R2", "wan", protocol, role)] * 3
    assert not any(e["nodeId"] == "R2" for e in hooks(r, protocol, role))
    if role == "send":
        assert {e["nodeId"] for e in events(r, "TX")} == {"R1"}
    assert {e["nodeId"] for e in events(r, "RIP_RX")} == ({"R2"} if role == "send" else {"R1"})
    assert {e["nodeId"] for e in events(r, "ROUTE") if e["data"]["after"]["direct"]} == {"R1", "R2"}
    assert r["metrics"]["lost"] == 0


def test_disabled_bridge_without_binding_and_disabled_forwarding_on_local_packets():
    p = mixed_lan()
    node(p, "S1")["protocolRoles"]["bridge"]["forward"] = None
    r = run(p)
    assert stopped(r) == [("S1", "p1", "bridge", "forward")] * 2
    assert not events(r, "SWITCH") and {e["nodeId"] for e in events(r, "TX")} == {"A"}
    assert r["metrics"]["lost"] == 4
    p = rip_pair()
    node(p, "R2")["protocolRoles"]["ipv4"] = dict(forward=None)
    r = run(p)
    assert not stopped(r) and len(events(r, "RIP_RX")) == 6


@pytest.mark.parametrize("device,protocol,role,phases,cause", [
    ("R1", "ipv4", "forward", [], "disabled_ipv4_forward"),
    ("R1", "icmp", "send", [], "ttl_expired"),
    ("PC-A", "icmp", "receive", ["generated"], "ttl_expired"),
])
def test_forward_and_icmp_gates_preserve_the_outward_loss(device, protocol, role, phases, cause):
    p = load("direct")
    p["settings"].update(captureInputs=True, captureBuiltins=True)
    p["flows"][0]["ttl"] = 1
    node(p, device)["protocolRoles"] = {protocol: {role: None}}
    r = run(p)
    assert stopped(r) == [(device, "lan1" if device == "R1" else "eth0", protocol, role)]
    assert [e["data"]["phase"] for e in events(r, "ICMP")] == phases
    assert r["metrics"]["packets"][0]["reason"] == cause


def test_optional_arp_reply_uses_native_implementation_only_for_that_callback():
    p = builtin_pair()
    source = ("class Program:\n"
              "    def on_resolve(self, local_ip, target_ip, now_ms):\n"
              "        return dict(action='request', reason='resolve')\n")
    selected = dict(id="resolve-only", name="resolve", protocol="arp", revision=1, source=source)
    p["protocols"] = dict(format="python-lab-protocols", version=1, programs=[selected], roles={})
    node(p, "A")["protocolRoles"] = dict(arp=dict(initiator=selected["id"]))
    result = run(p)
    first, last = hooks(result, "arp", "initiator")
    assert first["data"]["programId"] == "resolve-only" and not first["data"].get("builtin")
    assert last["data"]["callback"] == "on_reply" and last["data"]["builtin"]
    assert result["metrics"]["delivered"] == 1


def test_device_local_override_and_disabled_program_cannot_share_state_or_execute_hidden_code():
    p = mixed_lan()
    broken = dict(id="unused", name="unused", protocol="udp", revision=1,
                  source="raise RuntimeError('must not run')")
    p["protocols"]["programs"].append(broken)
    p["protocols"]["roles"] = dict(udp=dict(receive="unused"))
    node(p, "A")["protocolRoles"] = dict(udp=dict(receive=None))
    node(p, "B")["protocolRoles"]["udp"]["receive"] = "count-udp-v2"
    for _ in range(2):
        r = run(p)
        assert [e["data"]["reason"] for e in hooks(r, "udp", "receive")] == [
            f"本机已接收 {i} 报" for i in (1, 1, 2, 2)]
    node(p, "B")["protocolRoles"]["udp"]["receive"] = None
    r = run(p)
    assert [e["nodeId"] for e in events(r, "DELIVER")] == ["C", "C"]


@pytest.mark.parametrize("protocol,role,chosen", [
    ("udp", "receive", "count-udp-v2"), ("bridge", "forward", "std-bridge"),
    ("rip", "send", "std-rip-send"), ("rip", "receive", "std-rip-receive"),
])
def test_first_device_only_call_can_be_replayed_without_the_topology(protocol, role, chosen):
    p = rip_pair(disable=True) if protocol == "rip" else mixed_lan(disable=True)
    r = run(p)
    msg = dict(v=1, type="run.completed", runId="local", payload=r)
    seen = extract(msg, p)
    for entry in seen:
        e = r["events"][entry["seq"] - 1]
        assert e["kind"] != "PROTOCOL_OFF" and not e["data"].get("builtin")
    first = next(x for x in seen if x["protocol"] == protocol and x["role"] == role)
    assert first["programId"] == chosen
    experiment = extract(msg, p, seq=first["seq"], entry=first.get("entry"), part="experiment")
    library = experiment["protocols"]
    assert library["roles"] == {protocol: {role: chosen}}
    assert [item["id"] for item in library["programs"]] == [chosen]
    case, = experiment["steps"]
    result = trial(dict(protocols=library, case=case["case"], trusted=True))
    assert result["result"] == case["expect"]


def test_builtin_forwarding_and_reassembly_show_the_preceding_pieces_only():
    p = load("programmable")
    p["protocols"]["roles"] = dict(bridge=dict(forward="std-bridge"), rip=dict(receive="std-rip-receive"))
    p["settings"].update(captureInputs=True, captureBuiltins=True)
    r = run(p)
    forwards = hooks(r, "ipv4", "forward")
    assert any(e["data"]["action"] == "ttl_exceeded" for e in forwards)
    assert any(e["data"]["action"] == "need_fragment" for e in forwards)
    assert [e["data"]["inputs"]["type"] for e in hooks(r, "icmp", "send")] == [11, 3]
    split, = [e["data"] for e in forwards if len(e["data"]["outputs"]["packets"]) > 1]
    assert split["builtin"] and split["inputs"]["mtu"] == 620
    fragments = [Packet.parse(bytes.fromhex(raw)) for raw in split["outputs"]["packets"]]
    assert [part.offset for part in fragments] == [0, 75, 150]
    accepted = [e["data"] for e in hooks(r, "ipv4", "receive")
                if e["traceId"] == "packet-3" and e["nodeId"] == "PC-B"]
    assert [call["action"] for call in accepted] == ["wait", "wait", "deliver"]
    for i, call in enumerate(accepted):
        assert call["builtin"] and call["inputs"]["payload"] == fragments[i].data.hex()
        assert call["inputs"]["pieces"] == [dict(offset=f.offset, mf=f.mf, payload=f.data.hex())
                                              for f in fragments[:i]]
    assert accepted[-1]["outputs"]["payload"] == split["inputs"]["payload"]
