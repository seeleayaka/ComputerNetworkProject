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


def test_campus_and_missing_piece():
    project = read("campus")
    result = run(project)
    packets = result["metrics"]["packets"]
    delivered = [p for p in packets if p["fragments"] and p["status"] == "delivered"]
    first = delivered[0]
    assert first["path"] == ["PC-A", "S1", "R1", "R2", "R3", "R4", "S2", "PC-B"]
    events = [e for e in result["events"] if e["traceId"] == first["traceId"]]
    split, = [e["data"] for e in events if e["kind"] == "SPLIT"]
    assert [(h["len"], h["offset"], h["mf"]) for h in split["headersOut"]] == [
        (620, 0, True), (620, 75, True), (300, 150, False)]
    complete, = [e["data"] for e in events if e["kind"] == "REASSEMBLED"]
    assert complete["ranges"] == [[0, 600], [600, 1200], [1200, 1480]]
    assert len(complete["relatedSeq"]) == 2
    assert sum(e["kind"] == "DELIVER" for e in events) == 1
    project["settings"]["dropOnce"] = dict(flowId=first["flowId"], ordinal=first["ordinal"],
                                           nodeId="R2", portId="ppp23", fragmentIndex=2)
    missing = run(project)
    events = [e for e in missing["events"] if e["traceId"] == first["traceId"]]
    assert any(e["kind"] == "WIRE_DROP" and e["data"]["reason"] == "injected" for e in events)
    assert not any(e["kind"] in ("DELIVER", "REASSEMBLED") for e in events)
    start = min(e["tMs"] for e in events if e["nodeId"] == "PC-B" and e["kind"] == "RX")
    timeout, = [e for e in events if e["kind"] == "DROP" and e["data"]["reason"] == "reassembly_timeout"]
    assert timeout["tMs"] - start == 1000
    assert missing["metrics"]["delivered"] == len([p for p in packets if p["status"] == "delivered"]) - 1


def test_no_split_or_df():
    project = read("campus")
    port = next(p for n in project["nodes"] if n["id"] == "R2" for p in n["ports"] if p["id"] == "ppp23")
    port["mtu"] = 1500
    result = run(project)
    assert result["metrics"]["fragments"] == 0
    assert any("R2" in p["path"] and p["status"] == "delivered" for p in result["metrics"]["packets"])
    project = read("campus")
    project["flows"][0]["df"] = True
    result = run(project)
    assert result["metrics"]["fragments"] == 0
    assert result["metrics"]["packets"][0]["status"] == "delivered"
    assert any(e["kind"] == "ICMP" and e["data"] == dict(type=3, code=4, phase="received", mtu=620)
               for e in result["events"])


@pytest.mark.parametrize("node,pid,ttl", [("PC-A", "eth0", 64), ("R1", "lan2", 63)])
def test_split_before_cold_arp(node, pid, ttl):
    project = read("direct")
    port = next(p for n in project["nodes"] if n["id"] == node for p in n["ports"] if p["id"] == pid)
    port["mtu"] = 620
    result = run(project)
    assert result["metrics"]["delivered"] == 1
    events = result["events"]
    split, = [e for e in events if e["kind"] == "SPLIT"]
    assert split["nodeId"] == node
    assert [h["ttl"] for h in split["data"]["headersOut"]] == [ttl] * 3
    complete, = [e for e in events if e["kind"] == "REASSEMBLED"]
    frames = {e["data"]["frameId"] for e in events
              if e["kind"] == "TX" and e["data"]["frameHex"][24:28] == "0800"}
    receipts = [e["seq"] for e in events if e["kind"] == "RX" and
                e["nodeId"] == "PC-B" and e["data"]["frameId"] in frames]
    assert len(receipts) == 3
    assert complete["data"]["relatedSeq"] + [complete["parentSeq"]] == receipts
    project["settings"]["dropOnce"] = dict(flowId="data", ordinal=1, nodeId=node,
                                           portId=pid, fragmentIndex=2)
    missing = run(project)
    assert not missing["warnings"]
    assert missing["metrics"]["packets"][0]["reason"] == "reassembly_timeout"


def test_source_df():
    project = read("direct")
    next(n for n in project["nodes"] if n["id"] == "PC-A")["ports"][0]["mtu"] = 620
    project["flows"][0]["df"] = True
    result = run(project)
    assert result["metrics"]["packets"][0]["reason"] == "df_mtu"
    assert not any(e["kind"] in ("SPLIT", "TX", "ICMP") for e in result["events"])
