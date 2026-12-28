"""Read-only, prefix-only device inspection for A, B and independent verification."""
import json
import sys
from copy import deepcopy

import pytest

from netsim.__main__ import main
from netsim.hardware import CONTRACTS
from netsim.hardware.observe import inspect_node
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service.app import message, sample
from netsim.wire import WireError


def test_inspector_sees_exactly_one_event_prefix_and_does_not_run_code():
    project = sample("lan3.project.json")
    project["programs"][0]["source"] = "raise AssertionError('must not execute')"
    recorded = sample("run.completed.json")
    before = deepcopy(recorded)
    initial = inspect_node(project, "S1", recorded, seq=0)
    assert initial["cursor"]["counts"] == {}
    assert initial["state"]["fdb"] == []
    prior = inspect_node(project, "S1", recorded, seq=5)
    assert prior["state"]["fdb"] == []
    first = inspect_node(project, "S1", recorded, seq=6)
    assert first["cursor"]["counts"] == {"RX": 1, "SWITCH": 1}
    assert first["cursor"]["tMs"] == 261
    assert [r["portId"] for r in first["state"]["fdb"]] == ["p2"]
    final = inspect_node(project, "S1", recorded)
    assert len(final["state"]["fdb"]) == 2
    assert not any("source" in slot["binding"] for slot in final["software"]["slots"])
    first["state"]["fdb"].clear()
    final["physical"]["ports"][0]["connection"]["state"]["up"] = False
    assert recorded == before


def test_inspector_shows_epoch_and_live_carrier_from_the_same_patch():
    project = sample("lan3.project.json")
    project["actions"] = [dict(tMs=200, linkId="LC", up=False), dict(tMs=201, linkId="LC", up=True)]
    recorded = message("run.completed", "run", **simulate(project, load_programs(project)))
    for seq, up in [(0, True), (1, False), (2, True)]:
        card = inspect_node(project, "S1", recorded, seq=seq)
        cable = card["physical"]["ports"][2]["connection"]
        assert cable["configuredUp"] is True
        assert cable["state"] == {"up": up, "epoch": seq}
        assert card["state"]["ports"]["p3"]["up"] is up


@pytest.mark.parametrize("seq", [-1, 35, True, 0.0])
def test_invalid_cursor(seq):
    with pytest.raises(WireError, match="游标"):
        inspect_node(sample("lan3.project.json"), "S1", sample("run.completed.json"), seq=seq)


@pytest.mark.parametrize("change", ["ip", "link", "delay", "flow", "version", "count"])
def test_wrong_project_cannot_be_combined_with_a_valid_replay(change):
    project = sample("lan3.project.json")
    if change == "ip":
        project["nodes"][0]["ports"][0]["ip"] = "192.168.1.7"
    if change == "link":
        first, second = project["links"][:2]
        first["b"], second["b"] = second["b"], first["b"]
    if change == "delay":
        project["links"][0]["delayMs"] += 2
    if change == "flow":
        project["flows"][0]["ttl"] -= 1
    if change == "version":
        project["programs"][0]["id"] = project["nodes"][-1]["bindings"]["bridge"] = "different"
    if change == "count":
        project["flows"][0]["count"] += 1
    with pytest.raises(WireError):
        inspect_node(project, "S1", sample("run.completed.json"))


def test_cli_inspects_a_saved_replay_without_trust_flag(capsysbinary, monkeypatch):
    base = CONTRACTS / "examples"
    monkeypatch.setattr(sys, "argv", ["netsim", "inspect", "S1", "--project", str(base / "lan3.project.json"),
                                      "--replay", str(base / "run.completed.json"), "--seq", "6"])
    assert main() == 0
    out, err = capsysbinary.readouterr()
    assert not err
    assert json.loads(out)["cursor"]["seq"] == 6


def test_reject_other_message_types_and_invalid_patches():
    project = sample("lan3.project.json")
    with pytest.raises(WireError, match="run.completed"):
        inspect_node(project, "S1", sample("script.error.json"))
    recorded = sample("run.completed.json")
    recorded["payload"]["events"][5]["data"]["patch"][0]["path"] = "/nodes/S1/unknown"
    with pytest.raises(WireError):
        inspect_node(project, "S1", recorded, seq=0)
