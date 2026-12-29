"""Exercise application flows through the real virtual clock, links and callbacks."""
from dataclasses import replace

import pytest

from netsim.api import Port, Registry
from netsim.api.testing import RecordingContext

if not hasattr(Registry, "support_traffic"):
    pytest.skip("requires A's traffic-aware runner", allow_module_level=True)

from protocols import echo, ppp, wire
from protocols.distance import GROUP
from protocols.echo import Echo
from protocols.ip import Packet
from protocols.lan import Host
from scenarios.build import traffic_project
from tests.protocols.test_roles import events, hooks, load, run, standard_library


def echo_project(name="two-host", *, reply=True, size=128, ttl=64, df=False):
    project = load(name)
    project["protocols"] = standard_library()
    project["flows"][0].update(ipBytes=size, ttl=ttl, df=df, count=1,
                               traffic=dict(kind="echo", reply=reply))
    return project


def phases(result, trace="packet-1"):
    return [e["data"]["phase"] for e in events(result, "ECHO") if e["traceId"] == trace]


def ethernet_ip(result):
    for e in events(result, "TX"):
        if e["data"]["medium"] == "ethernet":
            frame = wire.read_ethernet(bytes.fromhex(e["data"]["frameHex"]))
            if frame.ether_type == wire.IPV4:
                yield e, Packet.parse(frame.payload)


@pytest.mark.parametrize("reply,cut", [(True, False), (False, False), (True, True)])
def test_echo_direct_reply_silence_and_break_in_flight(reply, cut):
    project = echo_project(reply=reply)
    if cut:
        # 51 + 51 ms for cold ARP, 52 ms each way for the 146-byte frames.
        project["actions"] = [dict(tMs=175, linkId="wire", up=False)]
    result = run(project)
    delivered, = events(result, "DELIVER")
    assert (delivered["nodeId"], delivered["tMs"]) == ("H2", 154)
    assert result["metrics"]["delivered"] == 1 and not events(result, "LOST")
    assert result["metrics"]["packets"][0]["path"] == ["H1", "H2"]
    assert not hooks(result, "icmp") and not hooks(result, "udp")
    observed = events(result, "ECHO")
    assert [e["traceId"] for e in observed] == ["packet-1"] * len(observed)
    assert observed[1]["seq"] < delivered["seq"] < observed[2]["seq"]
    assert all(e["data"] == Echo.request(1, 128).fields(e["data"]["phase"]) for e in observed)
    outgoing = list(ethernet_ip(result))
    request = outgoing[0][1]
    assert Echo.decode(request.data) == (echo.REQUEST, Echo.request(1, 128))
    if not reply:
        assert phases(result) == ["request", "received", "ignored"]
        assert len(outgoing) == 1
        return
    assert len(outgoing) == 2
    answer = outgoing[1][1]
    assert answer == replace(request, src=request.dst, dst=request.src,
                             data=Echo.request(1, 128).encode(echo.REPLY))
    if cut:
        assert phases(result) == ["request", "received", "reply"]
        drop, = events(result, "WIRE_DROP")
        assert drop["data"]["frameId"] == outgoing[1][0]["data"]["frameId"]
    else:
        assert phases(result) == ["request", "received", "reply", "returned"]
        assert (observed[-1]["nodeId"], observed[-1]["tMs"]) == ("H1", 206)


@pytest.mark.parametrize("ttl,df,err", [(1, False, (11, 0, None)), (64, True, (3, 4, 620))])
def test_echo_request_can_trigger_an_icmp_error(ttl, df, err):
    project = echo_project("direct", size=1500, ttl=ttl, df=df)
    next(p for n in project["nodes"] if n["id"] == "R1"
         for p in n["ports"] if p["id"] == "lan2")["mtu"] = 620
    result = run(project)
    assert phases(result) == ["request"] and not events(result, "DELIVER")
    generated, received = events(result, "ICMP")
    assert generated["nodeId"] == "R1" and received["nodeId"] == "PC-A"
    assert received["data"] == dict(type=err[0], code=err[1], mtu=err[2], phase="received")
    sent, accepted = hooks(result, "icmp")
    assert accepted["data"]["action"] == "accept"
    quote = bytes.fromhex(sent["data"]["outputs"]["raw"])[8:]
    assert quote == next(ethernet_ip(result))[1].encode()[:28]


@pytest.mark.parametrize("missing", [False, True])
def test_reply_fragments_use_the_return_link_and_never_redeliver(missing):
    project = echo_project(size=1500)
    project["nodes"][1]["ports"][0]["mtu"] = 620
    if missing:
        project["settings"]["dropOnce"] = dict(flowId="data", ordinal=1, nodeId="H2",
                                                portId="eth0", fragmentIndex=2)
    result = run(project)
    assert [e["nodeId"] for e in events(result, "DELIVER")] == ["H2"]
    assert [e["nodeId"] for e in events(result, "SPLIT")] == ["H2"]
    assert result["metrics"]["delivered"] == 1 and not events(result, "LOST")
    if missing:
        assert phases(result)[-1] == "reply" and not events(result, "REASSEMBLED")
        assert any(e["data"]["reason"] == "reassembly_timeout" for e in events(result, "DROP"))
    else:
        assert phases(result)[-1] == "returned"
        assert [e["nodeId"] for e in events(result, "REASSEMBLED")] == ["H1"]


def test_mixed_project_crosses_ppp_and_keeps_rip_independent():
    project = load("traffic")
    assert project == traffic_project()
    result = run(project)
    assert [p["status"] for p in result["metrics"]["packets"]] == [
        "delivered", "delivered", "lost", "delivered", "delivered", "delivered"]
    assert phases(result, "packet-3") == ["request"]
    assert phases(result, "packet-4") == ["request", "received", "reply", "returned"]
    assert phases(result, "packet-5") == ["request", "received", "ignored"]
    assert {e["traceId"] for e in hooks(result, "icmp")} == {"packet-3"}
    assert all(e["data"]["sequence"] == e["data"]["identifier"] == int(e["traceId"].split("-")[1])
               for e in events(result, "ECHO"))
    rip_count = 0
    hops = []
    for tx in events(result, "TX"):
        if tx["data"]["medium"] != "ppp":
            continue
        packet = Packet.parse(ppp.decode(bytes.fromhex(tx["data"]["frameHex"])))
        if packet.dst == GROUP:
            assert wire.read_udp(packet.src, packet.dst, packet.data)[:2] == (520, 520)
            rip_count += 1
        elif tx["traceId"] == "packet-4":
            assert packet.protocol == 1 and packet.ident == 4
            hops.append((tx["nodeId"], packet.offset))
    assert rip_count > 0
    assert hops == [("R1", 0), ("R2", 0), ("R2", 75), ("R2", 150),
                    ("R3", 0), ("R3", 75), ("R3", 150), ("R4", 0), ("R3", 0), ("R2", 0)]
    assert [e["nodeId"] for e in events(result, "REASSEMBLED")] == ["PC-B"]
    udp = [e["data"]["outputs"] for e in hooks(result, "udp", "receive") if e["nodeId"] == "PC-B"]
    assert [(p["src_port"], p["dst_port"], bytes.fromhex(p["payload"])) for p in udp] == [
        (12001, 5300, b"NetLab\x00\x7d\x7e"), (12001, 5300, wire.application(6, 100))]


def test_mixed_flows_share_cold_arp_but_keep_their_own_ports_and_payload():
    project = load("two-host")
    project["protocols"] = standard_library()
    base = dict(project["flows"][0], ipBytes=33)
    project["flows"] = [
        dict(base, id="a", traffic=dict(kind="udp", srcPort=12001, dstPort=5300, payload="007d7eff55")),
        dict(base, id="b"),
        dict(base, id="c", traffic=dict(kind="udp", srcPort=65535, dstPort=1)),
        dict(base, id="d", traffic=dict(kind="echo", reply=True)),
    ]
    result = run(project)
    assert result["metrics"]["delivered"] == 4 and len(events(result, "DELIVER")) == 4
    assert len([e for e in events(result, "ARP") if e["data"]["outcome"] == "waiting"]) == 3
    sent = [wire.read_udp(ip.src, ip.dst, ip.data) for _, ip in ethernet_ip(result) if ip.protocol == 17]
    assert sent == [(12001, 5300, bytes.fromhex("007d7eff55")), (40000, 9000, wire.application(2, 5)),
                    (65535, 1, wire.application(3, 5))]
    assert phases(result, "packet-4")[-1] == "returned"
    assert all(e["data"]["sequence"] == 4 for e in events(result, "ECHO"))


LOCAL, PEER = "192.168.1.10", "192.168.1.20"
MAC, REMOTE = "02:00:00:00:00:01", "02:00:00:00:00:02"


def endpoint(traffic):
    port = Port("eth0", "ethernet", True, MAC, LOCAL, 24)
    ctx = RecordingContext("H1", [port], traffic=traffic)
    return ctx, Host(ctx, None)


def test_unmatched_damaged_and_duplicate_replies_do_not_complete_a_request():
    ctx, host = endpoint(dict(kind="echo", reply=True))
    host.on_send("ping", 1, 7, PEER, 33, 64, False)
    host.on_frame("eth0", wire.arp(REMOTE, PEER, LOCAL, MAC))
    expected = Echo.request(7, 33)
    answer = Packet(PEER, LOCAL, 7, 64, 1, expected.encode(echo.REPLY))
    altered = [replace(answer, src="192.168.1.30"),
               replace(answer, data=answer.data[:-1] + bytes([answer.data[-1] ^ 1]))]
    for change in (dict(identifier=6), dict(sequence=9), dict(payload=b"other")):
        altered.append(replace(answer, data=replace(expected, **change).encode(echo.REPLY)))
    for incoming in (*altered, answer, answer):
        host.on_frame("eth0", wire.ethernet(MAC, REMOTE, wire.IPV4, incoming.encode()))
    assert [d["phase"] for k, d in ctx.events if k == "ECHO"] == ["request", "returned"]
    assert [d["reason"] for k, d in ctx.events if k == "DROP"] == [
        "echo_unmatched", "echo_checksum", "echo_header", "echo_header", "echo_unmatched", "echo_unmatched"]
    assert not any(k in ("ICMP", "DELIVER") for k, _ in ctx.events)


def test_receiver_checks_business_parameters_even_with_a_valid_udp_checksum():
    traffic = dict(kind="udp", srcPort=12001, dstPort=5300, payload="007d7eff55")
    ctx, host = endpoint(traffic)
    for sent in (dict(traffic, srcPort=12002), dict(traffic, dstPort=5301),
                 dict(traffic, payload="007d7eff56"), traffic):
        raw = wire.datagram(PEER, LOCAL, 1, 33, 64, False, traffic=sent)
        host.on_frame("eth0", wire.ethernet(MAC, REMOTE, wire.IPV4, raw))
    assert [d["reason"] for k, d in ctx.events if k == "DROP"] == ["udp_header", "udp_header", "udp_payload"]
    assert [d["ipBytes"] for k, d in ctx.events if k == "DELIVER"] == [33]
