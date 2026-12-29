"""Protocol contracts can be checked without creating a topology or a device."""
from copy import deepcopy
import json
from runpy import run_path
from types import SimpleNamespace

import pytest

from netsim.api import BadDecision, check_protocol, protocol_catalog
from netsim.hardware import CONTRACTS
from netsim.wire import WireError, validate_library, validate_project
from netsim.wire.__main__ import examples
from netsim.wire.events import ProtocolDecision

FOLDER = CONTRACTS / "protocols"


def read(name="arp"):
    return json.loads((FOLDER / f"{name}.library.json").read_bytes())


def test_catalog_and_generated_samples_are_reproducible_and_do_not_require_hardware():
    catalog = protocol_catalog()
    assert catalog == json.loads((CONTRACTS / "protocol-catalog.json").read_bytes())
    assert len(catalog["protocols"]) == 8
    for path, content in examples():
        assert path.read_text("utf-8") == content
        data = json.loads(content)
        assert validate_library(data).model_dump(exclude_unset=True) == data
        assert not {"nodes", "links", "bindings", "flows"} & data.keys()
    catalog["protocols"].clear()
    assert len(protocol_catalog()["protocols"]) == 8
    quiet, standard = read("quiet"), read()
    quiet["roles"]["arp"]["responder"] = "arp-v1"
    assert quiet == standard


def test_independent_arp_source_and_three_callbacks():
    normal = run_path(str(FOLDER / "arp.py"))["Program"]()
    silent = run_path(str(FOLDER / "arp-quiet.py"))["Program"]()
    local = "192.168.50.10"
    peer = "192.168.50.20"
    for target, action in [(local, "skip"), (peer, "request")]:
        assert check_protocol(normal, "arp", "initiator", "on_resolve", local_ip=local,
                              target_ip=target, now_ms=1)["action"] == action
    values = dict(local_ip=peer, sender_ip=local, sender_mac="02:00:00:00:00:01", now_ms=51)
    for instance, action in [(normal, "reply"), (silent, "ignore")]:
        assert check_protocol(instance, "arp", "responder", "on_request", **values)["action"] == action
    assert check_protocol(normal, "arp", "initiator", "on_reply", **values)["action"] == "accept"


def test_protocol_events_require_a_real_callback_and_a_matching_action():
    event = dict(protocol="arp", role="responder", callback="on_request", action="reply",
                 programId="answer", reason="应答", outputs={})
    ProtocolDecision.model_validate(event)
    for changed in (dict(action="accept"), dict(role="initiator"), dict(programId=None),
                    dict(outputs={"extra": 1}), dict(reason=" ")):
        with pytest.raises(ValueError):
            ProtocolDecision.model_validate({**event, **changed})
    del event["role"]
    with pytest.raises(ValueError):
        ProtocolDecision.model_validate(event)


@pytest.mark.parametrize("key,value", [
    ("nodeId", "H1"), ("type", "host"), ("portId", "eth0"), ("bindings", {}),
])
def test_source_cannot_require_an_entity(key, value):
    profile = read()
    profile["programs"][0][key] = value
    with pytest.raises(WireError):
        validate_library(profile)


def test_unknown_roles_wrong_protocol_and_duplicate_ids_are_rejected():
    profile = read()
    for roles in ({"arp": {"initiator": "nope"}}, {"rip": {"receive": "arp-v1"}},
                  {"arp": {"responder": "quiet-v1"}}, {"arp": {"initiator": "arp-v1", "host": "H1"}},
                  {"unknown": {}}, {"icmp": {"typo": "arp-v1"}}):
        with pytest.raises(WireError):
            validate_library(dict(profile, roles=roles))
    profile["programs"].append(deepcopy(profile["programs"][0]))
    with pytest.raises(WireError, match="重复"):
        validate_library(profile)


def test_draft_and_legacy_free_project_accept_nonexecuted_source_and_preserve_null():
    project = json.loads((FOLDER / "two-host.project.json").read_bytes())
    profile = read()
    profile["programs"][0]["source"] = "raise RuntimeError()"
    profile["roles"]["arp"]["responder"] = None
    project["protocols"] = profile
    assert validate_project(project).model_dump(exclude_unset=True) == project
    del profile["roles"]["arp"]["responder"]
    assert "responder" not in validate_library(profile).roles["arp"]


EXTERNAL = [
    (protocol, role, spec)
    for protocol, roles in protocol_catalog()["protocols"].items()
    for role, callbacks in roles.items()
    if f"{protocol}.{role}" not in protocol_catalog()["coreRoles"]
    for spec in callbacks
]


@pytest.mark.parametrize("protocol,role,spec", EXTERNAL)
def test_additional_role_signatures_and_no_output_actions(protocol, role, spec):
    name = spec["callback"]
    ref = dict(action=spec["actions"][-1], reason="对照")
    ref.update({key: [] if key in ("entries", "packets") else None for key in spec["outputs"][1:-1]})
    inputs = {key: b"sample" for key in spec["inputs"]}
    inputs["now_ms"] = 501

    def handler(*values):
        assert list(values) == list(inputs.values())
        return ref

    program = SimpleNamespace(**{name: handler})
    result = check_protocol(program, protocol, role, name, **inputs)
    assert result == ref and result is not ref
    ref["action"] = "invalid"
    with pytest.raises(BadDecision):
        check_protocol(program, protocol, role, name, **inputs)
    with pytest.raises(ValueError):
        check_protocol(program, protocol, role, name, **inputs, unexpected=3)


def test_rip_send_routes_are_read_only_and_output_is_detached():
    rows = [{"prefix": "192.168.10.0/24", "metric": 2}]

    def advertise(egress, neighbor_ip, routes, now_ms):
        with pytest.raises(TypeError):
            routes[0]["metric"] = 16
        return dict(action="advertise", entries=rows, reason="通告")

    args = dict(egress="wan1", neighbor_ip="224.0.0.9", routes=rows, now_ms=1)
    program = SimpleNamespace(on_advertise=advertise)
    result = check_protocol(program, "rip", "send", "on_advertise", **args)
    result["entries"][0]["metric"] = 99
    assert rows[0]["metric"] == 2
    rows[0]["metric"] = 17
    with pytest.raises(BadDecision):
        check_protocol(program, "rip", "send", "on_advertise", **args)
