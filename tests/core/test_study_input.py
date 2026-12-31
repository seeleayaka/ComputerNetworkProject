"""Serializable experiment plans and the binding of runs to their inputs."""
from copy import deepcopy

import pytest

from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service.app import sample
from netsim.wire import WireError, validate_study
from netsim.wire.calls import input_digest


def test_input_binding_ignores_layout_order_and_capture_but_not_an_unused_control():
    original = sample("lan3.project.json")
    result = simulate(original, load_programs(original))
    assert result["inputDigest"] == input_digest(original)
    # The v1 lan3 example also has to match a recording made before the
    # objective field existed. Recomputing both sides would miss schema drift.
    assert result["inputDigest"] == "2f6dbea200863e1bd4caee005b1e83f4974c8f81ff17defea028534db0d73308"
    annotated = dict(original, objective={"layer": "link", "question": "交换机如何学习？"})
    assert input_digest(annotated) == result["inputDigest"]
    assert simulate(annotated, load_programs(annotated)) == result
    copy = deepcopy(original)
    for key in ("links", "nodes", "flows"):
        copy[key].reverse()
    for node in copy["nodes"]:
        node["ports"].reverse()
        node["x"], node["y"] = 12, 18
    copy["settings"]["captureInputs"] = True
    assert input_digest(copy) == result["inputDigest"]
    # No RIP here. Two identical event histories must still be distinguishable.
    copy["settings"]["periodMs"] = 1000
    assert input_digest(copy) != result["inputDigest"]
    copy = deepcopy(original)
    copy["programs"][0]["source"] += "\n# revision"
    assert input_digest(copy) != result["inputDigest"]


@pytest.mark.parametrize("bad", [
    {"version": True}, {"trusted": True}, {"name": "   "}, {"name": "a\nb"},
    {"rules": []}, {"rules": [{"metric": "sent", "op": "==", "expected": True}]},
    {"rules": [{"metric": "sent", "op": "==", "expected": [1, 2]}]},
    {"rules": [{"metric": "sent", "op": "==", "expected": "2"}]},
    {"rules": [{"metric": "sent", "op": "observe", "expected": 2}]},
    {"rules": [{"metric": "sent", "op": "observe", "ordinal": 2}]},
    {"rules": [{"metric": "sent", "op": "observe", "someKey": 1}]},
    {"rules": [{"metric": "sent", "op": "observe"}] * 9},
    {"sweep": {"variable": "settings.periodMs", "values": [1000, 1000]}},
    {"sweep": {"variable": "settings.periodMs", "values": [1, True]}},
    {"sweep": {"variable": "settings.periodMs", "values": [1500]}},
    {"sweep": {"variable": "settings.periodMs", "values": list(range(13))}},
])
def test_invalid_plan_never_supplies_programs_or_ambiguous_rules(bad):
    with pytest.raises(WireError):
        validate_study(sample("lan3.study.json") | bad)


def test_accept_one_target_per_value_or_an_explicit_observation():
    study = sample("lan3.study.json")
    study["rules"][0]["expected"] = [2, 2, 2]
    assert validate_study(study).rules == study["rules"]
