"""Flow trace ownership, independent of the real C datagram codecs."""
import json
from ipaddress import IPv4Address
from struct import pack

import pytest

from netsim.api import Registry
from netsim.core.plan import plan
from netsim.hardware import CONTRACTS
from netsim.report import report
from netsim.runner import probe_frames as wire
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.wire import WireError, validate_message, validate_project


def project():
    data = json.loads((CONTRACTS / "experiments/services.project.json").read_bytes())
    validate_project(data)
    return data


class Marker:
    """Small Ethernet Echo fixtures independent of the protocol package."""

    def __init__(self, ctx, bindings):
        self.ctx = ctx

    def on_start(self):
        assert self.ctx.traffic is None

    def on_link(self, port_id, up):
        pass

    def on_timer(self, key):
        pass

    def echo(self, packet, phase):
        self.ctx.emit("ECHO", dict(identifier=packet, sequence=packet, phase=phase, payloadBytes=4))

    def frame(self, packet, reply):
        port = self.ctx.ports["eth0"]
        dst = "192.168.1.10" if reply else "192.168.1.20"
        peer = "02:00:00:00:00:01" if reply else "02:00:00:00:00:02"
        body = pack("!BBHHHI", 0 if reply else 8, 0, 0, packet, packet, packet)
        body = body[:2] + pack("!H", wire._checksum(body)) + body[4:]
        h = pack("!BBHHHBBH4s4s", 0x45, 0, 32, packet, 0, 64, 1, 0,
                 IPv4Address(port.ip).packed, IPv4Address(dst).packed)
        h = h[:10] + pack("!H", wire._checksum(h)) + h[12:]
        return wire.ethernet(peer, port.mac, wire.IPV4, h + body)

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        if (self.ctx.traffic or {}).get("kind") == "echo":
            self.echo(packet_id, "request")
            self.ctx.send("eth0", self.frame(packet_id, False))
            return
        self.ctx.send("eth0", bytes([packet_id]))

    def on_frame(self, port_id, raw):
        traffic = self.ctx.traffic
        if traffic:
            with pytest.raises(TypeError):
                traffic["kind"] = "other"
        packet = raw[19] if len(raw) > 1 else raw[0]
        if self.ctx.node_id == "H1":
            assert traffic["reply"]
            self.echo(packet, "returned")
            return
        probe = (traffic or {}).get("kind") == "echo"
        if probe:
            self.echo(packet, "received")
        elif traffic:
            assert traffic["dstPort"] == 5300 and bytes.fromhex(traffic["payload"]) == b"Lab!"
        self.ctx.emit("DELIVER", dict(dst=self.ctx.ports[port_id].ip, ipBytes=32))
        if probe:
            self.echo(packet, "reply" if traffic["reply"] else "ignored")
            if traffic["reply"]:
                self.ctx.send(port_id, self.frame(packet, True))


def run(data, *, supported=True):
    registry = Registry()
    registry.register("host", Marker)
    if supported:
        for kind in ("udp", "echo"):
            registry.support_traffic(kind)
    payload = simulate(data, load_programs(data), registry=registry)
    msg = dict(v=1, type="run.completed", runId="mixed", payload=payload)
    validate_message(msg)
    return msg


def test_traffic_is_per_trace_and_return_is_not_an_extra_delivery():
    data = project()
    for flow in data["flows"]:
        flow["startMs"] = 0
    msg = run(data)
    records = msg["payload"]["events"]
    sent = [e["data"]["traffic"] for e in records if e["kind"] == "SEND"]
    assert sent == [p["traffic"] for p in plan(data)["packets"]]
    summary = report(msg, project=data)
    assert summary["metrics"]["sent"] == summary["metrics"]["delivered"] == 3
    assert [p["path"] for p in summary["metrics"]["packets"]] == [["H1", "H2"]] * 3
    probes = {e["flowId"]: e for e in summary["echoes"]}
    assert probes["quiet"]["phase"] == "ignored" and probes["quiet"]["rttMs"] is None
    probe = probes["ping"]
    last = probe["events"][-1]
    assert probe["phase"] == "returned" and probe["rttMs"] == records[last-1]["tMs"] - probe["sentMs"]
    assert "echoes" not in report(msg, seq=0)
    partial = next(e for e in report(msg, seq=last - 1)["echoes"] if e["flowId"] == "ping")
    assert partial["phase"] == "reply" and partial["rttMs"] is None
    data["flows"][0]["traffic"]["dstPort"] += 1
    with pytest.raises(WireError):
        report(msg, project=data)


def test_unsupported_stack_fails_only_for_explicit_service():
    data = project()
    with pytest.raises(WireError, match="/flows/0/traffic"):
        run(data, supported=False)
    for flow in data["flows"]:
        del flow["traffic"]
    msg = run(data, supported=False)
    assert not any("traffic" in event["data"] for event in msg["payload"]["events"])
    assert "echoes" not in report(msg, project=data)


@pytest.mark.parametrize("index,changes", [
    (0, {"srcPort": 0}), (0, {"dstPort": 65536}), (0, {"dstPort": True}),
    (0, {"payload": "ffff"}), (0, {"payload": "zzzzzzzz"}), (0, {"payload": "abcd 123"}),
    (0, {"reply": True}), (1, {"reply": 1}), (1, {"kind": "unknown"}), (1, {"srcPort": 42}),
])
def test_service_inputs_are_strict(index, changes):
    data = project()
    data["flows"][index]["traffic"].update(changes)
    with pytest.raises(WireError):
        validate_project(data)


@pytest.mark.parametrize("phase,changes", [
    ("returned", {"identifier": 7}), ("received", {"sequence": 0}),
    ("request", {"payloadBytes": 8}), ("reply", {"phase": "ignored"}),
    ("ignored", {"phase": "reply"}), ("returned", {"phase": "received"}),
])
def test_corrupted_echo_cannot_be_replayed(phase, changes):
    msg = run(project())
    next(e["data"] for e in msg["payload"]["events"]
         if e["kind"] == "ECHO" and e["data"]["phase"] == phase).update(changes)
    with pytest.raises(WireError, match="回显"):
        validate_message(msg)


def test_loss_before_receive_and_loss_on_return_have_distinct_meanings():
    data = project()
    data["flows"] = [data["flows"][1]]
    data["flows"][0]["startMs"] = 0
    for when, status, phase in [(25, "lost", "lost"), (75, "delivered", "reply")]:
        data["actions"] = [dict(tMs=when, linkId="wire", up=False)]
        summary = report(run(data), project=data)
        assert summary["metrics"][status] == 1
        assert summary["echoes"][0]["phase"] == phase
        assert summary["echoes"][0]["rttMs"] is None


@pytest.mark.parametrize("damage", ["wrong-time", "dropped", "missing", "bytes", "port"])
def test_echo_receipt_must_be_supported_by_the_actual_local_frame(damage):
    data = project()
    data["flows"] = [data["flows"][1]]
    data["flows"][0]["startMs"] = 0
    msg = run(data)
    events = msg["payload"]["events"]
    answer = events[-1]
    assert answer["data"]["phase"] == "returned"
    if damage == "dropped":
        data["actions"] = [dict(tMs=75, linkId="wire", up=False)]
        msg = run(data)
        events = msg["payload"]["events"]
        assert events[-1]["kind"] == "WIRE_DROP"
        events.append(dict(answer, seq=len(events) + 1, parentSeq=len(events)))
    elif damage == "wrong-time":
        answer["tMs"] += 1
        msg["payload"]["endMs"] = max(msg["payload"]["endMs"], answer["tMs"])
    elif damage == "missing":
        events.pop()
        # A real local rejection on this frame remains a valid explanation.
        events.append(dict(answer, kind="DROP", data=dict(reason="policy")))
        validate_message(msg)
        events.pop()
    elif damage == "bytes":
        tx = next(e for e in reversed(events) if e["kind"] == "TX")
        raw = tx["data"]["frameHex"]
        tx["data"]["frameHex"] = raw[:-2] + f"{int(raw[-2:], 16) ^ 1:02x}"
    else:
        answer["portId"] = None
    with pytest.raises(WireError):
        validate_message(msg)
