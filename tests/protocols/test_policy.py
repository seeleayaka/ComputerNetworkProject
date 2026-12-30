import json
from pathlib import Path

import pytest
from netsim.api import check_bridge, check_rip
from protocols import bridge, flood, rip

cases = json.loads(Path("contracts/v1/examples/policy-cases.json").read_text("utf8"))


@pytest.mark.parametrize("case", cases["bridge"])
def test_bridge(case):
    assert check_bridge(bridge.Program(), **case["inputs"]) == case["expected"]


@pytest.mark.parametrize("case", cases["rip"])
def test_rip(case):
    assert check_rip(rip.Program(), **case["inputs"]) == case["expected"]


def test_only_change_switch():
    args = cases["bridge"][-1]["inputs"]
    decision = check_bridge(flood.Program(), **args)
    assert decision["learn"] is False
    assert decision["outputs"] == ["p2", "p3"]
