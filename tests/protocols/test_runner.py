"""Run only reviewed, local scenario fixtures with A's real runner."""
import json
from pathlib import Path

import pytest
from protocols import register_devices
from netsim.wire import validate_message, validate_project

pytest.importorskip("netsim.runner")
from netsim.runner.programs import load_programs
from netsim.runner.provider import StackProvider


def read(name):
    return json.loads(Path(f"scenarios/{name}.project.json").read_text("utf8"))


def run(project):
    validate_project(project)
    reply = StackProvider("protocols-v1", register_devices)(project, load_programs(project))
    validate_message(dict(v=1, type="run.completed", runId="local", payload=reply))
    return reply


@pytest.mark.parametrize("name,ports", [("lan3", ["p2"]), ("lan3-flood", ["p2", "p3"])])
def test_lan(name, ports):
    result = run(read(name))
    assert result["metrics"]["delivered"] == 2
    events = [e for e in result["events"] if e["traceId"] == "packet-2"]
    switch, = [e["data"] for e in events if e["kind"] == "SWITCH"]
    assert switch["outputs"] == ports
    assert [e["nodeId"] for e in events if e["kind"] == "DELIVER"] == ["B"]
    frames = {e["data"]["frameId"]: e["data"]["frameHex"] for e in events if e["kind"] == "TX"}
    seen = [frames[e["data"]["frameId"]] for e in events if e["kind"] == "RX" and e["nodeId"] == "C"]
    assert len(seen) == len(ports) - 1
    if seen:
        assert seen[0][24:28] == "0800"
        assert any(e["nodeId"] == "C" and e["kind"] == "DROP" and
                   e["data"]["reason"] == "mac_filter" for e in events)
