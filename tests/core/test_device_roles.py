"""Device selections stay out of source and survive the whole replay boundary."""
from copy import deepcopy
import json

import pytest

from netsim.api import Registry
from netsim.extract import extract
from netsim.hardware import CONTRACTS, describe_node
from netsim.hardware.observe import verify_project
from netsim.report import compare
from netsim.runner.chain import chain
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.wire import WireError, validate_library, validate_message, validate_project
from netsim.wire.library import active_roles, device_roles, effective_bindings


def project():
    root = CONTRACTS / "protocols"
    p = json.loads((root / "two-host.project.json").read_bytes())
    p["protocols"] = json.loads((root / "quiet.library.json").read_bytes())
    p["flows"] = []
    p["settings"]["captureInputs"] = True
    return p


class Listener:
    """Use the real device dispatcher without generating any application packet."""

    def __init__(self, ctx, bindings):
        self.ctx = ctx

    def on_start(self):
        c = self.ctx
        if not c.allow_protocol("udp", "send", port_id="eth0"):
            return
        fields = dict(src_ip=c.ports["eth0"].ip, dst_ip="192.168.1.1",
                      src_port=8000, dst_port=9000, payload=b"test")
        choice = c.decide("udp", "send", "on_encode", port_id="eth0", **fields)
        if choice is None and c.capture_builtins:
            c.observe_builtin("udp", "send", "on_encode", port_id="eth0", inputs=fields,
                              result=dict(action="drop", raw=None, reason="fixture rejected"))

    def on_link(self, *args): pass
    def on_send(self, *args): pass
    def on_frame(self, *args): pass
    def on_timer(self, *args): pass


def run(p):
    validate_project(p)
    reg = Registry()
    reg.register("host", Listener)
    reg.support_device_roles()
    reg.support("udp", "send")
    data = simulate(p, load_programs(p), registry=reg)
    message = dict(v=1, type="run.completed", runId="unit", payload=data)
    validate_message(message)
    verify_project(p, data)
    return message


def add_sender(p):
    p["protocols"]["programs"].append(dict(
        id="sender", protocol="udp", name="UDP", revision=1,
        source="class Program:\n"
               "    calls = 0\n"
               "    def on_encode(self, a, b, s, d, payload, now):\n"
               "        self.calls += 1\n"
               "        return dict(action='send', raw=payload, reason=str(self.calls))\n",
    ))


def test_overrides_win_only_on_the_chosen_device_and_do_not_mutate_defaults():
    p = project()
    first, second = p["nodes"]
    first["protocolRoles"] = {"arp": {"responder": "arp-v1"}, "udp": {"receive": None}}
    before = deepcopy(p)
    assert validate_project(p).model_dump(exclude_unset=True) == p
    roles = active_roles(p, first)
    assert roles["arp"] == {"initiator": "arp-v1", "responder": "arp-v1"}
    roles["arp"].clear()
    assert active_roles(p, second)["arp"]["responder"] == "quiet-v1"
    card = describe_node(p, first["id"])["software"]["selections"]
    assert card["arp"]["initiator"]["source"] == "experiment"
    assert card["arp"]["responder"]["source"] == "device"
    assert not card["udp"]["receive"]["enabled"]
    assert card["udp"]["send"]["source"] == "builtin"
    assert p == before


@pytest.mark.parametrize("choices", [
    {"rip": {"receive": None}}, {"bridge": {"forward": None}}, {"ipv4": {"forward": None}},
    {"udp": {"send": "missing"}}, {"udp": {"receive": "arp-v1"}}, {"ppp": {"send": None}},
    {"arp": {"responder": False}}, {"bad": {}}, {"udp": None}, None,
])
def test_invalid_selections_are_not_portable_even_in_drafts(choices):
    p = project()
    p["nodes"][0]["protocolRoles"] = choices
    for runnable in (False, True):
        with pytest.raises(WireError) as exc:
            validate_project(p, for_run=runnable)
        assert exc.value.path.startswith("/nodes/0/protocolRoles")


def test_only_local_reference_can_be_extracted_and_its_source_survives():
    p = project()
    add_sender(p)
    p["nodes"][0]["protocolRoles"] = {"udp": {"send": "sender"}}
    p["nodes"][1]["protocolRoles"] = {"udp": {"send": None}}
    result = run(p)
    hit, stop = result["payload"]["events"]
    assert hit["data"]["programId"] == "sender" and hit["nodeId"] == "H1"
    assert stop["kind"] == "PROTOCOL_OFF" and stop["nodeId"] == "H2"
    assert stop["data"] == {"protocol": "udp", "role": "send"}
    case, = extract(result, p)
    experiment = extract(result, p, seq=case["seq"], part="experiment")
    assert experiment["protocols"]["roles"] == {"udp": {"send": "sender"}}
    assert chain({"experiment": experiment})["steps"][0]["differences"] == []
    with pytest.raises(WireError):
        extract(result, p, seq=stop["seq"])
    result["payload"]["deviceRoles"]["H2"]["udp"]["send"] = "sender"
    with pytest.raises(WireError):
        validate_message(result)
    with pytest.raises(WireError):
        verify_project(p, result["payload"])


def test_explicit_stop_never_loads_the_hidden_source_and_instances_do_not_leak():
    p = project()
    add_sender(p)
    p["protocols"]["roles"]["udp"] = {"send": "sender"}
    first = run(p)
    assert [e["data"]["reason"] for e in first["payload"]["events"]] == ["1", "1"]
    assert run(p) == first
    for n in p["nodes"]:
        n["protocolRoles"] = {"udp": {"send": None}}
    p["protocols"]["programs"][-1]["source"] = "not python!"
    assert all(e["kind"] == "PROTOCOL_OFF" for e in run(p)["payload"]["events"])


def test_no_activity_still_preserves_exact_local_version_and_null():
    p = project()
    before = run(p)
    p["nodes"][0]["protocolRoles"] = {"arp": {"responder": None}, "ipv4": {}}
    assert device_roles(p) == {"H1": {"arp": {"responder": None}}}
    after = run(p)
    assert not after["payload"]["events"]
    assert compare(before, after)["path"].startswith("/deviceRoles/")
    with pytest.raises(WireError):
        verify_project(p, before["payload"])


def test_native_outputs_are_validated_and_never_disguised_as_source():
    p = project()
    p["settings"]["captureBuiltins"] = True
    result = run(p)
    row = result["payload"]["events"][0]["data"]
    assert row["builtin"] and row["programId"] is None and row["inputs"]["payload"] == "74657374"
    assert not extract(result, p)
    for key, value in [("builtin", False), ("programId", "quiet-v1"), ("inputs", None)]:
        invalid = deepcopy(result)
        invalid["payload"]["events"][0]["data"][key] = value
        with pytest.raises(WireError):
            validate_message(invalid)
    del result["payload"]["captureBuiltins"]
    with pytest.raises(WireError):
        validate_message(result)
    del p["settings"]["captureInputs"]
    with pytest.raises(WireError):
        validate_project(p)


def test_legacy_binding_can_be_disabled_or_overridden_without_loading_it():
    p = json.loads((CONTRACTS / "examples/lan3.project.json").read_bytes())
    switch = next(n for n in p["nodes"] if n["type"] == "switch")
    old = next(pr for pr in p["programs"] if pr["id"] == switch["bindings"]["bridge"])
    new = dict(old, id="libraryBridge", protocol="bridge")
    del new["slot"]
    p["protocols"] = dict(format="python-lab-protocols", version=1, programs=[new], roles={})
    old["source"] = "raise RuntimeError('must not load')"
    switch["protocolRoles"] = {"bridge": {"forward": "libraryBridge"}}
    validate_project(p)
    assert effective_bindings(p, switch) == {"bridge": "libraryBridge"}
    assert load_programs(p)[switch["id"]]["bridge"]
    switch["protocolRoles"]["bridge"]["forward"] = None
    assert load_programs(p)[switch["id"]] == {}
    del switch["bindings"]
    validate_project(p)
    with pytest.raises(WireError, match="接入设备"):
        simulate(p, load_programs(p))


def test_responder_can_be_selected_without_a_synthetic_initiator():
    p = project()
    p["flows"] = json.loads((CONTRACTS / "protocols/two-host.project.json").read_bytes())["flows"]
    p["protocols"]["roles"] = {"arp": {"responder": "quiet-v1"}}
    validate_library(p["protocols"])
    msg = dict(v=1, type="run.completed", runId="single", payload=simulate(p, load_programs(p)))
    row, = extract(msg, p)
    assert row["callback"] == "on_request" and row["nodeId"] == "H2"
    assert extract(msg, p, seq=row["seq"], part="library")["roles"] == p["protocols"]["roles"]
