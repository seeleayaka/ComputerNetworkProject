"""Real fragment deadlines and malformed input at the IPv4 service boundary."""
from dataclasses import replace

import pytest

pytest.importorskip("netsim.runner")

from netsim.api import Port
from netsim.api.testing import RecordingContext
from netsim.runner.roles import trial
from protocols import internet, ppp, wire
from protocols.ip import Packet
from protocols.lan import Host
from protocols.templates.icmp import Program as ICMP
from protocols.templates.ipv4 import Program as IPv4
from tests.protocols.test_roles import VECTORS, events, hooks, load, run, standard_library


def direct(size, mtu):
    project = load("direct")
    project["flows"][0]["ipBytes"] = size
    project["protocols"] = standard_library()
    next(p for n in project["nodes"] if n["id"] == "R1"
         for p in n["ports"] if p["id"] == "lan2")["mtu"] = mtu
    return project


@pytest.mark.parametrize("mtu,size,lengths", [
    (68, 68, [68]), (68, 69, [68, 21]), (69, 69, [69]), (69, 70, [68, 22]),
    (620, 621, [620, 21]), (627, 627, [627]), (627, 628, [620, 28]),
])
def test_mtu_check_precedes_eight_byte_alignment(mtu, size, lengths):
    project = direct(size, mtu)
    project["flows"][0]["df"] = size == mtu
    result = run(project)
    decision, = hooks(result, "ipv4", "forward")
    parts = [Packet.parse(bytes.fromhex(raw)) for raw in decision["data"]["outputs"]["packets"]]
    assert [len(p.encode()) for p in parts] == lengths
    assert [p.mf for p in parts] == [True] * (len(parts) - 1) + [False]
    assert [p.offset * 8 for p in parts] == [sum(n - 20 for n in lengths[:i]) for i in range(len(parts))]
    assert [e["data"]["ipBytes"] for e in events(result, "DELIVER")] == [size]


@pytest.mark.parametrize("gap", [998, 1000, 1002])
def test_last_fragment_at_reassembly_deadline(gap):
    # 600 B already in the first fragment. At 4 kbit/s, another byte costs 2 ms.
    project = direct(600 + gap // 2 - 18, 620)
    next(link for link in project["links"] if link["id"] == "PC-B-S2")["rateKbps"] = 4
    result = run(project)
    first, last = [e["tMs"] for e in events(result, "RX") if e["nodeId"] == "PC-B"
                   and result["events"][e["parentSeq"] - 1]["data"]["frameHex"][24:28] == "0800"]
    assert last - first == gap
    if gap <= 1000:  # The clock processes arriving frames before same-time timers.
        assert [e["tMs"] for e in events(result, "DELIVER")] == [last]
        assert not events(result, "DROP")
    else:
        assert not events(result, "DELIVER") and not events(result, "REASSEMBLED")
        assert [(e["tMs"], e["data"]["reason"]) for e in events(result, "DROP")] == [
            (first + 1000, "reassembly_timeout"), (last, "duplicate")]


SRC, DST = "192.168.1.1", "192.168.1.2"
MAC = "02:00:00:00:00:02"


def receive(host, packet):
    frame = wire.ethernet(MAC, "02:00:00:00:00:01", wire.IPV4, packet.encode())
    host.on_frame("lan", frame)


def receiver(**policies):
    port = Port("lan", "ethernet", True, MAC, DST, 24)
    ctx = RecordingContext("pc", [port], policies={(k, "receive"): v for k, v in policies.items()})
    return ctx, Host(ctx, None)


def test_duplicate_does_not_extend_deadline_and_conflict_closes_only_its_datagram():
    ctx, host = receiver(ipv4=IPv4())
    first, last = Packet.parse(wire.datagram(SRC, DST, 1, 116, 64, False)).fragments(68)
    second = Packet.parse(wire.datagram(SRC, DST, 2, 116, 64, False)).fragments(68)
    receive(host, last)
    ctx.advance_to(999)
    receive(host, last)
    assert list(ctx.timers.values()) == [1000]
    receive(host, second[0])
    receive(host, replace(second[1], offset=5))
    receive(host, second[1])
    assert list(ctx.timers.values()) == [1000]
    ctx.advance_to(1000)
    key, _ = ctx.timers.popitem()
    host.on_timer(key)
    receive(host, first)
    assert [d["reason"] for kind, d in ctx.events if kind == "DROP"] == [
        "fragment_overlap", "duplicate", "reassembly_timeout", "duplicate"]
    assert not any(k in ("REASSEMBLED", "DELIVER") for k, _ in ctx.events)
    for part in reversed(Packet.parse(wire.datagram(SRC, DST, 3, 116, 64, False)).fragments(68)):
        receive(host, part)
    assert [d["ident"] for k, d in ctx.events if k == "REASSEMBLED"] == [3]
    assert sum(k == "DELIVER" for k, _ in ctx.events) == 1 and not ctx.timers


@pytest.mark.parametrize("old,offset,mf,size", [
    ([(0, True), (1, True)], 1, False, 8),  # contradictory final flag at the same offset
    ([(2, False)], 2, False, 8),             # same offset, different data
    ([(2, False)], 3, False, 8),             # two ends behind a gap
    ([(0, True)], 1, True, 7),               # unaligned non-final fragment
    ([], 8191, False, 1),                    # reassembled size exceeds the IP limit
])
def test_standalone_reassembly_rejects_invalid_pieces(old, offset, mf, size):
    packet = Packet(SRC, DST, 1, 64, 17, b"Y" * size, mf=mf, offset=offset)
    inputs = dict(header=internet.header(packet), payload=packet.data.hex(), now_ms=0,
                  pieces=[dict(offset=i, mf=more, payload="58" * 8) for i, more in old])
    case = dict(protocol="ipv4", role="receive", callback="on_receive", inputs=inputs)
    decision = trial(dict(protocols=standard_library(), case=case, trusted=True))["result"]
    assert decision["action"] == "drop" and decision["payload"] is None


@pytest.mark.parametrize("role,field,value", [
    ("send", "ttl", 0), ("forward", "len", 47), ("receive", "len", 47),
])
def test_invalid_header_cannot_produce_a_send_or_delivery(role, field, value):
    case = next(v["case"] for v in VECTORS if v["case"]["protocol"] == "ipv4"
                and v["case"]["role"] == role)
    inputs = case["inputs"]
    changed = dict(inputs, header={**inputs["header"], field: value})
    result = trial(dict(protocols=standard_library(), case=dict(case, inputs=changed), trusted=True))["result"]
    assert result["action"] == "drop"


@pytest.mark.parametrize("ttl,kind,code,mtu,cause", [
    (2, 11, 0, None, "ttl_expired"), (3, 3, 4, 620, "df_mtu"),
])
def test_ttl_precedes_df_and_icmp_quotes_the_failing_hop(ttl, kind, code, mtu, cause):
    project = load("programmable")
    flow = next(f for f in project["flows"] if f["id"] == "df")
    project["flows"] = [dict(flow, ipBytes=621, ttl=ttl)]
    result = run(project)
    packet, = result["metrics"]["packets"]
    assert packet["reason"] == cause and packet["path"] == ["PC-A", "S1", "R1", "R2"]
    assert not events(result, "DELIVER") and not events(result, "SPLIT")
    assert [(e["nodeId"], e["data"]) for e in events(result, "ICMP")] == [
        ("R2", dict(type=kind, code=code, mtu=mtu, phase="generated")),
        ("PC-A", dict(type=kind, code=code, mtu=mtu, phase="received"))]
    tx = [e["data"] for e in events(result, "TX") if e["traceId"] == packet["traceId"]]
    quoted, reply = [ppp.decode(bytes.fromhex(t["frameHex"])) for t in tx if t["medium"] == "ppp"]
    icmp = Packet.parse(reply)
    assert Packet.parse(quoted).ttl == ttl - 1
    assert (icmp.protocol, icmp.src, icmp.dst) == (1, "10.0.12.2", "192.168.10.10")
    assert icmp.data[8:] == quoted[:28] and wire._checksum(icmp.data) == 0
    assert icmp.data.hex() == hooks(result, "icmp", "send")[0]["data"]["outputs"]["raw"]
    returned = wire.read_ethernet(bytes.fromhex(tx[-1]["frameHex"]))
    assert Packet.parse(returned.payload) == replace(icmp, ttl=63)


@pytest.mark.parametrize("custom", [False, True])
def test_invalid_icmp_dropped_before_policy_or_event_validation(custom):
    ctx, host = receiver(icmp=ICMP()) if custom else receiver()
    original = Packet.parse(wire.datagram(DST, SRC, 3, 69, 3, True))
    quote = original.encode()[:28]
    bad_header = quote[:10] + bytes([quote[10] ^ 1]) + quote[11:]
    for mtu, body in ((1, quote), (1501, quote), (68, quote[:-1]), (68, bad_header)):
        # The outer checksum is valid in each case.
        raw = ICMP().on_error(3, 4, mtu, body, 0)["raw"]
        receive(host, Packet(SRC, DST, 3, 64, 1, raw))
    assert [data["reason"] for kind, data in ctx.events] == [
        "icmp_mtu", "icmp_mtu", "icmp_quote", "icmp_quote"]
    receive(host, original.icmp(SRC, 3, 4, 68))
    assert ctx.events[-1] == ("ICMP", dict(type=3, code=4, mtu=68, phase="received"))
