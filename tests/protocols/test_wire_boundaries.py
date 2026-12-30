"""Cross-check real protocol calls against standalone decisions and the wire."""
import json

import pytest

pytest.importorskip("netsim.runner")

from netsim.api import protocol_catalog
from netsim.runner.programs import load_programs
from netsim.runner.provider import StackProvider
from netsim.runner.roles import trial
from netsim.wire import validate_message
from protocols import ppp, register_devices, services, wire
from protocols.templates import ethernet, udp
from protocols.templates.ppp import Program as PPP
from tests.protocols.test_roles import events, hooks, load, run, standard_library


def test_live_calls_replay_as_standalone_cases(monkeypatch):
    """Use the inputs from devices, including snapshots, not the example vectors."""
    project = load("programmable")
    library = project["protocols"]
    catalog = protocol_catalog()["protocols"]
    calls = []

    def record(node, protocol, role, callback, inputs, result):
        # Convert read-only snapshots and Python bytes to the editor's JSON form.
        def encode(value):
            return value.hex() if isinstance(value, bytes) else dict(value)

        case = dict(protocol=protocol, role=role, callback=callback, inputs=inputs)
        snapshot, decision = json.loads(json.dumps([case, result], default=encode))
        calls.append((node, snapshot, decision))

    decide = services.decide

    def observe(ctx, protocol, role, callback, *, port_id=None, validate=None, **inputs):
        result = decide(ctx, protocol, role, callback, port_id=port_id, validate=validate, **inputs)
        record(ctx.node_id, protocol, role, callback, dict(inputs, now_ms=ctx.now_ms), result)
        return result

    # The two original slots use positional calls and their own replay events.
    def observe_slot(node, protocol, program):
        role = "forward" if protocol == "bridge" else "receive"
        spec, = catalog[protocol][role]
        method = getattr(program, spec["callback"])

        def invoke(*args):
            result = method(*args)
            inputs = dict(zip(spec["inputs"], args, strict=True))
            record(node, protocol, role, spec["callback"], inputs, result)
            return result

        setattr(program, spec["callback"], invoke)

    monkeypatch.setattr(services, "decide", observe)
    bindings = load_programs(project)
    for node, slots in bindings.items():
        for protocol, program in slots.items():
            observe_slot(node, protocol, program)
    replay = StackProvider("protocols-v1", register_devices)(project, bindings)

    covered = set()
    decisions = iter(events(replay, "PROTOCOL"))
    switches = iter(events(replay, "SWITCH"))
    entries = iter((e, item) for e in events(replay, "RIP_RX") for item in e["data"]["entries"])
    for node, case, result in calls:
        key = case["protocol"], case["role"], case["callback"]
        request = dict(protocols=library, trusted=True, case=case)
        if key not in covered:
            validate_message(dict(v=1, type="protocol.test", runId="live", payload=request))
            covered.add(key)
        single = trial(request)
        assert single["result"] == result, (node, case)
        inputs = case["inputs"]
        if inputs["now_ms"] < 0:
            continue  # Warm-up is folded into the initial snapshot.
        if key[0] == "bridge":
            event = next(switches)
            data = event["data"]
            assert {k: data[k] for k in result} == result
        elif key[:2] == ("rip", "receive"):
            event, data = next(entries)
            assert inputs["entry"] == dict(prefix=data["prefix"], metric=data["advertised"])
            assert (data["action"], data["reason"]) == (result["action"], result["reason"])
        else:
            event = next(decisions)
            data = event["data"]
            assert (data["protocol"], data["role"], data["callback"]) == key
            assert dict(data["outputs"], action=data["action"], reason=data["reason"]) == result
            if key[0] in ("ethernet", "ppp") and key[1] == "receive":
                rx = replay["events"][event["parentSeq"] - 1]
                tx = replay["events"][rx["parentSeq"] - 1]
                assert (rx["kind"], tx["kind"]) == ("RX", "TX")
                assert inputs["raw"] == tx["data"]["frameHex"]
        assert (node, inputs["now_ms"]) == (event["nodeId"], event["tMs"])
        assert single["programId"] == data["programId"]
    assert not any(next(it, None) for it in (decisions, switches, entries))
    assert covered == {(p, r, s["callback"]) for p, roles in library["roles"].items()
                       for r in roles for s in catalog[p][r]}
    assert len(covered) == 17
    for tx in events(replay, "TX"):
        encode = replay["events"][tx["parentSeq"] - 1]
        assert encode["data"]["outputs"]["raw"] == tx["data"]["frameHex"]


def test_ppp_escape_also_covers_both_fcs_octets():
    # Reflected CRC-16 of ff 03 00 21 7d 7e 48 66 is 0x7d7e, low byte first.
    payload = bytes.fromhex("7d7e4866")
    raw = bytes.fromhex("7e ff030021 7d5d7d5e4866 7d5e7d5d 7e")
    assert PPP().on_encode(payload, 0)["raw"] == ppp.encode(payload) == raw
    assert PPP().on_decode(raw, 0)["payload"] == ppp.decode(raw) == payload
    for damaged in (raw[:-2] + b"\x7e", raw[:-3] + b"\x7d\x5e\x7e", raw[:6] + b"\x7e" + raw[7:]):
        with pytest.raises(wire.FrameError):
            ppp.decode(damaged)
        assert PPP().on_decode(damaged, 0)["action"] == "drop"


def test_udp_odd_payload_zero_sum_and_length():
    src, dst = "192.168.10.10", "192.168.20.10"
    payload = bytes.fromhex("a10a00")
    # Folded sum is ffff. Do not transmit the odd-length pad or a zero checksum.
    raw = bytes.fromhex("9c40 2328 000b ffff a10a00")
    program = udp.Program()
    assert program.on_encode(src, dst, 40000, 9000, payload, 0)["raw"] == raw
    assert wire.udp(src, dst, 40000, 9000, payload) == raw
    assert wire.read_udp(src, dst, raw) == (40000, 9000, payload)
    assert program.on_decode(src, dst, raw, 0)["payload"] == payload
    # Decrease the length word by one and compensate in the checksum word.
    wrong_size = bytes.fromhex("9c40 2328 000a 0001 a10a00")
    assert udp.checksum(src, dst, wrong_size) == 0
    for bad in (raw[:7], raw[:-1], raw + b"\0", wrong_size, raw[:6] + b"\0\0" + payload, raw[:-1] + b"X"):
        with pytest.raises(wire.FrameError):
            wire.read_udp(src, dst, bad)
        assert program.on_decode(src, dst, bad, 0)["action"] == "drop"
    with pytest.raises(wire.FrameError, match="udp_checksum"):
        wire.read_udp(src, "192.168.20.11", raw)
    assert program.on_decode(src, "192.168.20.11", raw, 0)["action"] == "drop"


@pytest.mark.parametrize("size", [45, 46, 47])
def test_ethernet_pad_never_enters_udp_or_crosses_arp_domains(size):
    project = load("direct")
    project["protocols"] = standard_library()
    project["flows"][0]["ipBytes"] = size
    result = run(project)
    assert result["metrics"]["delivered"] == 1
    requests = []
    for tx in events(result, "TX"):
        raw = bytes.fromhex(tx["data"]["frameHex"])
        frame = wire.read_ethernet(raw)
        assert ethernet.Program().on_decode(raw, 0)["payload"] == frame.payload
        if frame.ether_type == wire.ARP:
            if wire.read_arp(frame)[0] == "request":
                requests.append((tx["nodeId"], *wire.read_arp(frame)[1:]))
        else:
            assert len(raw) == max(64, size + 18)
            assert frame.payload[size:] == bytes(max(0, 46 - size))
            assert wire.read_datagram(frame.payload, "192.168.20.10")[2] == size
    assert requests == [
        ("PC-A", "192.168.10.10", "192.168.10.1"), ("S1", "192.168.10.10", "192.168.10.1"),
        ("R1", "192.168.20.1", "192.168.20.10"), ("S2", "192.168.20.1", "192.168.20.10")]
    assert [e["nodeId"] for e in hooks(result, "arp", "responder")] == ["R1", "PC-B"]
    received, = hooks(result, "udp", "receive")
    assert len(bytes.fromhex(received["data"]["outputs"]["payload"])) == size - 28
