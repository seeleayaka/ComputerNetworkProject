"""M03–M07. Exercise the same protocol library across hardware and stack boundaries."""
import asyncio
from copy import deepcopy
import json

import pytest

from netsim.api import BadDecision, Port, Registry
from netsim.api.testing import RecordingContext
from netsim.core.plan import plan
from netsim.hardware import CONTRACTS
from netsim.hardware.observe import inspect_node
from netsim.report import compare, report
from netsim.runner.engine import simulate
from netsim.runner.programs import WorkerError, load_programs
from netsim.runner.worker import execute
from netsim.service.app import message, sample
from netsim.wire import WireError, validate_project


def project(library="arp", name=None):
    folder = CONTRACTS / "protocols"
    base = sample(name) if name else json.loads((folder / "two-host.project.json").read_bytes())
    base["protocols"] = json.loads((folder / f"{library}.library.json").read_bytes())
    return base


def run(p, registry=None):
    validate_project(p)
    result = simulate(p, load_programs(p), registry=registry)
    msg = message("run.completed", "trial", **result)
    assert report(msg, project=p)["metrics"] == result["metrics"]
    return msg


def events(m, kind):
    return [e for e in m["payload"]["events"] if e["kind"] == kind]


def test_one_receiver_change_determines_delivery_and_first_difference():
    normal, quiet = project(), project("quiet")
    a, b = run(normal), run(quiet)
    assert compare(a, b)["firstSeq"] == 7
    assert [e["tMs"] for e in events(a, "TX")] == [0, 51, 102]
    assert [e["tMs"] for e in events(a, "RX")] == [51, 102, 154]
    assert [e["tMs"] for e in events(a, "DELIVER")] == [154]
    assert [e["data"]["action"] for e in events(a, "PROTOCOL")] == ["request", "reply", "accept"]
    assert [e["data"]["action"] for e in events(b, "PROTOCOL")] == ["request", "ignore"]
    assert len(events(b, "TX")) == 1 and not events(b, "DELIVER")
    loss, = report(b, project=quiet)["losses"]
    assert (loss["cause"]["tMs"], loss["doneMs"], loss["reason"]) == (1500, 2500, "arp_timeout")
    assert inspect_node(quiet, "H2", b, seq=6)["cursor"]["counts"] == {"RX": 1}
    assert inspect_node(quiet, "H2", b, seq=7)["cursor"]["counts"]["PROTOCOL"] == 1
    assert inspect_node(quiet, "H2", b)["state"]["arp"] == []
    with pytest.raises(WireError, match="协议角色"):
        report(b, project=normal)
    with pytest.raises(WireError, match="协议角色"):
        report(a, project={k: v for k, v in normal.items() if k != "protocols"})
    assert run(normal) == a


def test_default_receiver_disabled_receiver_and_optional_reply_have_different_semantics():
    p = project()
    p["protocols"]["programs"][0]["source"] = (
        "class Program:\n    def on_resolve(self, *args): return dict(action='request', reason='test')"
    )
    roles = p["protocols"]["roles"]["arp"]
    del roles["responder"]
    original = run(p)
    assert len(events(original, "PROTOCOL")) == 1 and len(events(original, "DELIVER")) == 1
    roles["responder"] = None
    blocked = run(p)
    assert events(blocked, "PROTOCOL")[1]["data"]["programId"] is None
    assert len(events(blocked, "TX")) == 1 and not events(blocked, "DELIVER")
    del roles["responder"]
    with pytest.raises(WireError):
        report(blocked, project=p)


@pytest.mark.parametrize("before,after,sends", [("request", "skip", 0), ("accept", "ignore", 2)])
def test_sender_controls_request_and_acceptance_independently(before, after, sends):
    p = project()
    sender = p["protocols"]["programs"][0]
    sender["source"] = sender["source"].replace(f'"{before}"', f'"{after}"')
    m = run(p)
    assert len(events(m, "TX")) == sends and not events(m, "DELIVER")
    assert events(m, "DROP")[-1]["data"]["reason"] == "arp_timeout"
    if not sends:
        assert not any(e["data"]["outcome"] == "sent" for e in events(m, "ARP"))


def test_library_reuse_no_switch_arp_no_per_device_binding_or_mutation():
    lan = project(name="lan3.project.json")
    old = lan.pop("programs")[0]
    for node in lan["nodes"]:
        node.pop("bindings")
    library = lan["protocols"]
    library["programs"].append(dict(id="learn", protocol="bridge", name="学习", revision=1,
                                    source=old["source"]))
    library["roles"]["bridge"] = {"forward": "learn"}
    before = deepcopy(lan)
    assert plan(lan)["nodes"]["S1"]["bindings"] == {"bridge": "learn"}
    m = run(lan)
    assert m["payload"]["metrics"]["delivered"] == 2
    assert {e["nodeId"] for e in events(m, "PROTOCOL")} == {"A", "B"}
    assert {e["data"]["programId"] for e in events(m, "SWITCH")} == {"learn"}
    card = inspect_node(lan, "S1", m)
    assert card["software"]["slots"][0]["binding"]["id"] == "learn"
    assert lan == before


def test_role_selection_is_preserved_even_if_no_frame_triggers_a_callback():
    p = project()
    p["flows"] = []
    a = run(p)
    assert not events(a, "PROTOCOL")
    assert a["payload"]["protocolRoles"]["arp"]["responder"] == "arp-v1"
    p["protocols"]["roles"]["arp"]["responder"] = None
    with pytest.raises(WireError, match="协议角色"):
        report(a, project=p)
    assert compare(a, run(p))["path"] == "/protocolRoles/arp/responder"


def test_legacy_library_override_does_not_edit_old_project_and_can_be_removed():
    lan = sample("lan3.project.json")
    original = run(lan)
    old_source = lan["programs"][0]["source"]
    source = (CONTRACTS / "examples/bridge-flood.py").read_text("utf-8")
    lan["protocols"] = dict(format="python-lab-protocols", version=1,
                            programs=[dict(id="flood", protocol="bridge", revision=1, name="泛洪", source=source)],
                            roles={"bridge": {"forward": "flood"}})
    m = run(lan)
    assert all(e["data"]["programId"] == "flood" for e in events(m, "SWITCH"))
    assert len(events(m, "TX")) > len(events(original, "TX"))
    assert lan["programs"][0]["source"] == old_source
    del lan["protocols"]
    assert run(lan) == original


@pytest.mark.parametrize("source,code,line", [
    ("class Program\n    pass", "PROGRAM_SYNTAX", 1),
    ("class Program:\n    def on_resolve(self, *args): raise ValueError('secret')", "PROGRAM_RUNTIME", 2),
    ("class Program:\n    def on_resolve(self, *args): return {'action':'bad','reason':'secret'}",
     "BAD_DECISION", 2),
])
def test_worker_localizes_first_invoked_role_without_source_or_userdata(source, code, line):
    p = project()
    p["protocols"]["programs"][0]["source"] = source
    with pytest.raises(WorkerError) as caught:
        asyncio.run(execute(p))
    data = caught.value.payload
    assert (data["code"], data["line"], data["nodeId"], data["programId"]) == (code, line, "H1", "arp-v1")
    assert data["path"] == "/protocols/programs/0/source" and "secret" not in data["message"]


class MarkerStack:
    """A service adapter fixture. Markers prove dispatch, not a working PPP codec."""

    def __init__(self, ctx, bindings):
        self.ctx = ctx

    def on_start(self):
        result = self.ctx.decide("ppp", "send", "on_encode", payload=b"abc")
        if result is None:
            self.ctx.send("eth0", b"default")
        elif result["action"] == "send":
            self.ctx.send("eth0", result["raw"])

    def on_frame(self, *args): pass
    def on_link(self, *args): pass
    def on_send(self, *args): pass
    def on_timer(self, *args): pass


def test_declared_service_default_replacement_independent_state_and_invalid_output():
    p = project()
    p["flows"] = []
    registry = Registry()
    registry.register("host", MarkerStack)
    base = run(p, registry)
    assert [bytes.fromhex(e["data"]["frameHex"]) for e in events(base, "TX")] == [b"default"] * 2
    lib = p["protocols"]
    lib["roles"] = {"ppp": {"send": "test-codec"}}
    program = dict(id="test-codec", name="marker", revision=1, protocol="ppp", source="""
calls = 0
class Program:
    def on_encode(self, payload, now_ms):
        global calls
        calls += 1
        return dict(action='send', raw=payload + bytes([calls]), reason=str(now_ms))
""")
    lib["programs"].append(program)
    with pytest.raises(WireError, match="未接入") as caught:
        run(p, registry)
    assert caught.value.path == "/protocols/roles/ppp/send"
    registry.support("ppp", "send")
    with pytest.raises(ValueError):
        registry.support("ppp", "send")
    with pytest.raises(ValueError):
        registry.support("ppp", "typo")
    m = run(p, registry)
    assert len(events(m, "PROTOCOL")) == len(events(m, "TX")) == 2
    for e in events(m, "TX"):
        cause = m["payload"]["events"][e["parentSeq"] - 1]
        assert cause["kind"] == "PROTOCOL" and cause["nodeId"] == e["nodeId"]
        assert cause["data"]["outputs"]["raw"] == e["data"]["frameHex"] == "61626301"
    assert run(p, registry) == m
    program["source"] = program["source"].replace("action='send'", "action='stop'")
    with pytest.raises(WorkerError) as error:
        run(p, registry)
    assert error.value.payload["code"] == "BAD_DECISION"


def test_recording_context_uses_virtual_time_and_validates_results():
    class Codec:
        def on_encode(self, payload, now_ms):
            return dict(action="send", raw=payload, reason=str(now_ms))

    ctx = RecordingContext("sample", [], now_ms=101, policies={("ppp", "send"): Codec()})
    assert ctx.decide("ppp", "receive", "on_decode", raw=b"message") is None
    assert ctx.decide("ppp", "send", "on_encode", payload=b"message")["reason"] == "101"
    ctx.advance_to(400)
    assert ctx.decide("ppp", "send", "on_encode", payload=b"message")["reason"] == "400"


def test_stack_validation_stays_outside_the_callback_and_locates_invalid_wire_bytes():
    class Codec:
        def on_encode(self, payload, now_ms):
            return dict(action="send", raw=payload, reason="malformed")

    def reject(result):
        assert result["raw"] == b"data"
        raise BadDecision("invalid frame")

    ctx = RecordingContext("N", [Port("p", "ppp", True)], policies={("ppp", "send"): Codec()})
    with pytest.raises(BadDecision):
        ctx.decide("ppp", "send", "on_encode", port_id="p", validate=reject, payload=b"data")
    with pytest.raises(ValueError, match="端口"):
        ctx.decide("ppp", "send", "on_encode", port_id="missing", payload=b"data")

    class CheckedStack(MarkerStack):
        def on_start(self):
            self.ctx.decide("ppp", "send", "on_encode", port_id="eth0", validate=reject, payload=b"data")

    p = project()
    p["flows"] = []
    p["protocols"]["roles"] = {"ppp": {"send": "bad"}}
    p["protocols"]["programs"] = [dict(
        id="bad", name="bad", protocol="ppp", revision=1,
        source="class Program:\n    def on_encode(self, payload, now_ms):\n"
               "        return dict(action='send', raw=payload, reason='malformed')\n")]
    registry = Registry()
    registry.register("host", CheckedStack)
    registry.support("ppp", "send")
    with pytest.raises(WorkerError) as raised:
        run(p, registry)
    problem = raised.value.payload
    assert (problem["code"], problem["programId"], problem["line"]) == ("BAD_DECISION", "bad", 2)
    assert problem["path"] == "/protocols/programs/0/source"
