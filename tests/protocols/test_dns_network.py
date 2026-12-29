"""DNS A, routed return fragments, local role overrides and failures."""
import json

import pytest

from netsim.api import Registry

if not hasattr(Registry, "support_dns"):
    pytest.skip("requires A's DNS runner", allow_module_level=True)

from netsim.api.testing import RecordingContext
from netsim.extract import extract
from netsim.hardware import CONTRACTS
from netsim.runner.chain import chain
from netsim.runner.programs import WorkerError
from protocols import wire
from protocols.dns import Question
from protocols.ip import Packet
from protocols.lan import Host
from scenarios.device_roles import builtin_pair, dns_project
from tests.protocols.test_device_gates import LAN, MAC, PEER
from tests.protocols.test_role_instruments import frames, node, stopped
from tests.protocols.test_roles import VECTORS, events, hooks, load, run


def direct():
    p = builtin_pair()
    p["flows"][0].update(ipBytes=54, traffic=dict(kind="dns", name="lab.test", answerIp="192.0.2.7"))
    return p


def phases(result, packet=1):
    return [e["data"]["phase"] for e in events(result, "DNS") if e["traceId"] == f"packet-{packet}"]


def select(p, device, role, source):
    choice = dict(id="lab-dns", protocol="dns", name="DNS", revision=1, source=source)
    p["protocols"] = dict(format="python-lab-protocols", version=1, programs=[choice], roles={})
    node(p, device)["protocolRoles"] = {"dns": {role: choice["id"]}}


def test_routed_dns_a_and_nxdomain_follow_real_bytes_and_one_delivery():
    p = load("roles-dns")
    assert p == dns_project()
    r = run(p)
    assert r["metrics"]["sent"] == r["metrics"]["delivered"] == 2
    assert [e["nodeId"] for e in events(r, "SPLIT")] == ["R2"]
    assert [e["nodeId"] for e in events(r, "REASSEMBLED")] == ["H1"]
    assert [e["data"]["action"] for e in hooks(r, "dns")] == [
        "send", "send", "accept", "send", "send", "not_found"]
    assert all(e["data"]["builtin"] for e in hooks(r, "dns"))
    for i, flow in enumerate(p["flows"], 1):
        traffic = flow["traffic"]
        q = Question(traffic["name"], i)
        trace = f"packet-{i}"
        query, received, reply, returned = [e for e in events(r, "DNS") if e["traceId"] == trace]
        delivery, = [e for e in events(r, "DELIVER") if e["traceId"] == trace]
        assert phases(r, i) == ["query", "received", "reply", "returned"]
        assert [e["nodeId"] for e in (query, received, delivery, reply, returned)] == [
            "H1", "H2", "H2", "H2", "H1"]
        assert received["seq"] < delivery["seq"] < reply["seq"]
        address = traffic["answerIp"]
        for e in (query, received, reply, returned):
            request = e in (query, received)
            assert e["data"] == q.event(e["data"]["phase"], q.query() if request else q.answer(address),
                                        None if request else address)
        endpoints = [e for e in events(r, "TX") if e["traceId"] == trace and e["nodeId"] in ("H1", "H2")]
        packets = [Packet.parse(f.payload) for e in endpoints
                   if (f := wire.read_ethernet(bytes.fromhex(e["data"]["frameHex"]))).ether_type == wire.IPV4]
        outbound, inbound = packets
        assert (inbound.src, inbound.dst) == (outbound.dst, outbound.src)
        assert inbound.ttl == 64 and not inbound.df
        assert len(outbound.encode()) == flow["ipBytes"]
        assert len(inbound.encode()) == flow["ipBytes"] + (16 if address else 0)
        assert wire.read_udp(outbound.src, outbound.dst, outbound.data) == (49152 + i, 53, q.query())
        assert wire.read_udp(inbound.src, inbound.dst, inbound.data) == (53, 49152 + i, q.answer(address))


def test_lost_response_fragment_keeps_query_delivery_and_next_transaction():
    p = dns_project()
    p["settings"]["dropOnce"] = dict(flowId="lookup", ordinal=1, nodeId="R2",
                                      portId="wan", fragmentIndex=2)
    r = run(p)
    assert phases(r) == ["query", "received", "reply"]
    assert phases(r, 2)[-1] == "returned"
    assert r["metrics"]["delivered"] == 2 and not events(r, "LOST")
    assert not events(r, "REASSEMBLED")
    assert any(e["nodeId"] == "H1" and e["data"]["reason"] == "reassembly_timeout"
               for e in events(r, "DROP"))


def test_dns_request_and_answer_cross_the_mtu_independently():
    p = dns_project()
    for device in ("R1", "R2"):
        next(port for port in node(p, device)["ports"] if port["id"] == "wan")["mtu"] = 68
    # The 16-byte A record moves the answer's boundary from name length 22 to 6.
    p["flows"] = [
        dict(p["flows"][0], id=f"query{i}", startMs=300 + i * 700, ipBytes=46 + n,
             traffic=dict(kind="dns", name="a" * n, answerIp="192.0.2.7"))
        for i, n in enumerate((1, 6, 7, 22, 23, 63))
    ]
    r = run(p)
    assert r["metrics"]["delivered"] == len(p["flows"])
    for i, flow in enumerate(p["flows"], 1):
        assert phases(r, i) == ["query", "received", "reply", "returned"]
        expected = [host for host, size in (("H2", flow["ipBytes"]), ("H1", flow["ipBytes"] + 16))
                    if size > 68]
        assert [e["nodeId"] for e in events(r, "REASSEMBLED") if e["traceId"] == f"packet-{i}"] == expected


def test_dns_and_udp_share_arp_but_keep_independent_transactions():
    p = direct()
    original = p["flows"][0]
    p["flows"] = [
        dict(original, id="a", count=2),
        dict(original, id="b", traffic=dict(kind="dns", name="lab.test", answerIp=None)),
        dict(original, id="c", traffic=dict(kind="udp", srcPort=49153, dstPort=53)),
    ]
    r = run(p)
    assert r["metrics"]["sent"] == r["metrics"]["delivered"] == 4
    assert len([e for e in events(r, "ARP") if e["data"]["outcome"] == "waiting"]) == 2
    for e in events(r, "SEND"):
        data = e["data"]
        answers = [a["data"] for a in events(r, "DNS") if a["traceId"] == e["traceId"]]
        if data["traffic"]["kind"] == "udp":
            assert not answers
        else:
            assert [a["txid"] for a in answers] == [data["packetId"]] * 4
            assert answers[-1]["phase"] == "returned"
            assert answers[-1]["address"] == data["traffic"]["answerIp"]


def test_return_link_cut_after_delivery_never_creates_a_second_terminal_event():
    p = direct()
    p["actions"] = [dict(tMs=175, linkId="wire", up=False)]
    r = run(p)
    assert phases(r) == ["query", "received", "reply"]
    assert len(events(r, "DELIVER")) == 1 and not events(r, "LOST")
    assert [e["data"]["reason"] for e in events(r, "WIRE_DROP")] == ["link_changed_in_flight"]


def test_expired_dns_does_not_invoke_the_responder():
    p = dns_project()
    p["flows"] = [dict(p["flows"][0], ttl=1)]
    r = run(p)
    assert phases(r) == ["query"] and not hooks(r, "dns", "responder")
    assert not events(r, "DELIVER") and r["metrics"]["packets"][0]["reason"] == "ttl_expired"
    assert [(e["nodeId"], e["data"]["type"], e["data"]["code"]) for e in events(r, "ICMP")] == [
        ("R1", 11, 0), ("H1", 11, 0)]


@pytest.mark.parametrize("device,role", [("A", "initiator"), ("B", "responder")])
def test_disabled_dns_stops_before_delivery(device, role):
    p = direct()
    node(p, device)["protocolRoles"] = {"dns": {role: None}}
    r = run(p)
    assert stopped(r) == [(device, "eth0", "dns", role)]
    assert phases(r) == ([] if device == "A" else ["query"])
    assert not events(r, "DELIVER") and not hooks(r, "dns", role)
    assert r["metrics"]["packets"][0]["reason"] == "disabled_dns_" + role


def test_program_ignoring_a_query_is_distinct_from_a_disabled_responder():
    p = direct()
    select(p, "B", "responder", """class Program:
    def on_request(self, raw, answer_ip, now_ms):
        return dict(action='ignore', reason='quiet', raw=None)
""")
    r = run(p)
    assert phases(r) == ["query", "received", "ignored"]
    assert events(r, "DNS")[-1]["data"]["raw"] == Question("lab.test", 1).query().hex()
    assert not stopped(r) and len(events(r, "DELIVER")) == 1
    assert len(hooks(r, "udp", "send")) == 1


def test_program_drop_prevents_even_the_first_dns_packet():
    p = direct()
    select(p, "A", "initiator", """class Program:
    def on_query(self, name, txid, now_ms):
        return dict(action='drop', reason='stop', raw=None)
    def on_response(self, raw, name, txid, now_ms):
        raise AssertionError('no response expected')
""")
    r = run(p)
    assert not phases(r) and not frames(r) and not hooks(r, "udp")
    assert r["metrics"]["packets"][0]["reason"] == "dns_query_drop"


def test_client_can_ignore_a_valid_returned_frame():
    p = direct()
    select(p, "A", "initiator", f"""class Program:
    def on_query(self, name, txid, now_ms):
        return dict(action='send', reason='query', raw={Question('lab.test', 1).query()!r})
    def on_response(self, raw, name, txid, now_ms):
        return dict(action='ignore', reason='client ignores the answer', address=None)
""")
    r = run(p)
    assert phases(r) == ["query", "received", "reply"] and len(events(r, "DELIVER")) == 1
    assert [e["data"]["action"] for e in hooks(r, "dns", "initiator")] == ["send", "ignore"]
    assert len(hooks(r, "udp", "receive")) == 2


def test_server_cannot_substitute_a_different_address():
    p = direct()
    select(p, "B", "responder", f"""class Program:
    def on_request(self, raw, answer_ip, now_ms):
        return dict(action='send', reason='wrong record', raw={Question('lab.test', 1).answer('192.0.2.8')!r})
""")
    with pytest.raises(WorkerError) as error:
        run(p)
    assert error.value.payload["code"] == "BAD_DECISION"
    assert error.value.payload["programId"] == "lab-dns"


def test_native_handoffs_match_the_three_topology_free_dns_examples():
    vectors = {v["case"]["callback"]: v for v in VECTORS if v["case"]["protocol"] == "dns"}
    calls = hooks(run(direct()), "dns")
    assert len(calls) == len(vectors) == 3
    for call in calls:
        data = call["data"]
        example = vectors[data["callback"]]
        assert data["role"] == example["case"]["role"]
        assert data["inputs"] == dict(example["case"]["inputs"], now_ms=call["tMs"])
        assert dict(data["outputs"], action=data["action"], reason=example["result"]["reason"]) == example["result"]


def test_dns_template_and_native_services_use_the_same_wire():
    path = CONTRACTS / "experiments/dns-peer.experiment.json"
    if not path.is_file():
        pytest.skip("A 8eb6183 has DNS vectors but predates the editable DNS experiment")
    library = json.loads(path.read_bytes())["protocols"]
    p = dns_project()
    native = run(p)
    p["protocols"]["programs"].extend(library["programs"])
    for host, role in [("H1", "initiator"), ("H2", "responder")]:
        node(p, host)["protocolRoles"] = {"dns": {role: library["roles"]["dns"][role]}}
    programmed = run(p)
    assert native["metrics"] == programmed["metrics"] and frames(native) == frames(programmed)
    assert [e["data"] for e in events(native, "DNS")] == [e["data"] for e in events(programmed, "DNS")]
    message = dict(v=1, type="run.completed", runId="lookup", payload=programmed)
    for event in hooks(programmed, "dns"):
        data = event["data"]
        assert data["programId"] and not data.get("builtin")
        solo = extract(message, p, seq=event["seq"], part="experiment")
        step, = chain(dict(experiment=solo, trusted=True))["steps"]
        assert step["inputs"] == data["inputs"]
        assert step["result"] == dict(data["outputs"], action=data["action"], reason=data["reason"])
        assert step["differences"] == []


def test_only_a_matching_answer_can_complete_a_live_transaction():
    address = "192.0.2.7"
    ctx = RecordingContext("A", [LAN], traffic=dict(kind="dns", name="lab.test", answerIp=address))
    host = Host(ctx, None)
    host.on_send("f", 1, 7, PEER, 54, 64, False)
    host.on_frame("lan", wire.arp(MAC, PEER, LAN.ip, LAN.mac))
    q = Question("lab.test", 7)
    correct = q.answer(address)
    for src, dst, raw in [
        ("192.168.1.3", q.client_port, correct), (PEER, q.client_port + 1, correct),
        (PEER, q.client_port, Question(q.name, 8).answer(address)),
        (PEER, q.client_port, Question("bad.test", 7).answer(address)),
        (PEER, q.client_port, q.answer("192.0.2.8")),
        (PEER, q.client_port, correct), (PEER, q.client_port, correct),
    ]:
        datagram = Packet(src, LAN.ip, 7, 64, 17, wire.udp(src, LAN.ip, 53, dst, raw))
        host.on_frame("lan", wire.ethernet(LAN.mac, MAC, wire.IPV4, datagram.encode()))
    assert [d["phase"] for k, d in ctx.events if k == "DNS"] == ["query", "returned"]
    assert [d["reason"] for k, d in ctx.events if k == "DROP"] == [
        "dns_unmatched", "dns_unmatched", "dns_response", "dns_response", "dns_answer", "dns_unmatched"]
    assert not any(k == "DELIVER" for k, _ in ctx.events)
