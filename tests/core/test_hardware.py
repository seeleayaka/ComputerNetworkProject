import json
from copy import deepcopy
from inspect import signature

import pytest

from netsim.api import BridgeDecision, BridgeProgram, RipDecision, RipProgram
from netsim.hardware import CONTRACTS, catalog, describe_node


@pytest.mark.parametrize("kind,program,decision", [
    ("switch", BridgeProgram, BridgeDecision),
    ("router", RipProgram, RipDecision),
])
def test_card_matches_the_frozen_python_callback(kind, program, decision):
    slot = catalog()["devices"][kind]["software"]["slots"][0]
    method = getattr(program, slot["callback"])
    assert list(signature(method).parameters)[1:] == slot["inputs"]
    assert set(slot["outputs"]) == set(decision.__required_keys__)


def test_no_fixed_topology_and_only_three_device_types():
    profiles = catalog()
    assert set(profiles["devices"]) == {"host", "switch", "router"}
    assert profiles["devices"]["host"]["physical"]["maxPorts"] == 1
    assert profiles["link"]["queue"] == "fifo-per-direction"
    assert profiles["devices"]["router"]["physical"]["media"] == ["ethernet", "ppp"]
    for key, profile in profiles["devices"].items():
        assert profile["type"] == key and profile["v"] == 1
        assert "nodes" not in profile
        for slot in profile["software"]["slots"]:
            assert slot["event"] in profile["events"]
    assert [p["id"] for p in profiles["devices"]["switch"]["software"]["slots"]] == ["bridge"]
    assert [p["id"] for p in profiles["devices"]["router"]["software"]["slots"]] == ["rip"]
    assert not profiles["devices"]["host"]["software"]["slots"]
    profiles["devices"]["router"]["physical"]["media"].clear()
    assert catalog()["devices"]["router"]["physical"]["media"]


def test_device_description_is_a_local_copy_without_source():
    project = json.loads((CONTRACTS / "examples/lan3.project.json").read_text("utf-8"))
    original = deepcopy(project)
    card = describe_node(project, "S1")
    assert card["state"] is None
    assert card["observables"]["tables"] == ["fdb"]
    assert card["software"]["slots"][0]["binding"]["id"] == original["programs"][0]["id"]
    assert "source" not in card["software"]["slots"][0]["binding"]
    ports = card["physical"]["ports"]
    assert {p["connection"]["peer"]["nodeId"] for p in ports} == {"A", "B", "C"}
    ports[0]["config"]["mtu"] = 777
    ports[0]["connection"]["peer"].clear()
    assert project == original
    with pytest.raises(KeyError):
        describe_node(project, "missing")


def test_card_uses_only_the_supplied_snapshot():
    base = CONTRACTS / "examples"
    project = json.loads((base / "lan3.project.json").read_text("utf-8"))
    snapshot = json.loads((base / "run.completed.json").read_text("utf-8"))["payload"]["initial"]
    card = describe_node(project, "S1", snapshot=snapshot)
    assert set(card["state"]) == {"ports", "fdb"}
    assert card["state"]["fdb"] == []
    card["state"]["fdb"].append({})
    assert not snapshot["nodes"]["S1"]["fdb"]
