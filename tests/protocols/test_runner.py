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


def test_direct():
    result = run(read("direct"))
    assert result["metrics"]["delivered"] == 1
    forward, = [e["data"] for e in result["events"] if e["kind"] == "FORWARD"]
    assert forward["headerIn"]["ttl"] == 64
    assert forward["headersOut"][0]["ttl"] == 63
    assert forward["headersOut"][0]["checksum"] != forward["headerIn"]["checksum"]
    assert next(e["data"] for e in result["events"] if e["kind"] == "SUBNET")["nextHop"] == "192.168.10.1"


def test_ttl():
    project = read("direct")
    project["flows"][0]["ttl"] = 1
    result = run(project)
    assert result["metrics"]["lost"] == 1
    assert [(e["data"]["type"], e["data"]["phase"]) for e in result["events"]
            if e["kind"] == "ICMP"] == [(11, "generated"), (11, "received")]


def test_wrong_mask():
    project = read("direct")
    next(n for n in project["nodes"] if n["id"] == "PC-A")["ports"][0]["bits"] = 16
    result = run(project)
    assert result["metrics"]["packets"][0]["reason"] == "arp_timeout"
    assert next(e["data"] for e in result["events"] if e["kind"] == "SUBNET")["nextHop"] == "192.168.20.10"


def test_route_and_reject():
    project = read("campus")
    # Isolate routing before the fragmentation comparison.
    project["flows"][0]["ipBytes"] = 128
    result = run(project)
    routes = [e["data"]["after"] for e in result["events"] if e["kind"] == "ROUTE"
              and e["nodeId"] == "R1" and e["data"]["prefix"] == "192.168.20.0/24"]
    from itertools import groupby
    assert [m for m, _ in groupby(row["metric"] for row in routes)] == [2, 16, 4, 2]
    assert any("R2" in p["path"] and p["status"] == "delivered" for p in result["metrics"]["packets"])
    rejected = read("campus-reject")
    rejected["flows"] = project["flows"]
    control = run(rejected)
    assert all("R2" not in p["path"] for p in control["metrics"]["packets"])
    assert control["metrics"]["packets"][-1]["status"] == "delivered"
    assert any(d["reason"] == "实验拒绝备用通告" for e in control["events"]
               if e["kind"] == "RIP_RX" for d in e["data"]["entries"])
