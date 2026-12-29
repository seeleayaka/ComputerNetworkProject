"""Preflight and physical timing. Marker frames do not claim IP or RIP delivery."""
from copy import deepcopy
import json
import sys

import pytest

from netsim.__main__ import main
from netsim.api import Registry, check_rip
from netsim.core.plan import plan
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service.app import sample
from netsim.wire import WireError, validate_message


def test_direct_and_campus_have_distinct_address_domains_and_directional_mtu():
    direct = plan(sample("direct.project.json"))
    assert [s["prefix"] for s in direct["networks"]] == ["192.168.10.0/24", "192.168.20.0/24"]
    assert len(direct["nodes"]) == 5 and len(direct["links"]) == 4
    assert direct["packets"][0]["ttl"] == 64
    assert len(direct["packets"]) == 1 and direct["minEndMs"] == 2750
    campus = plan(sample("campus.project.json"))
    assert len(campus["nodes"]) == len(campus["links"]) == 8
    assert [net["prefix"] for net in campus["networks"] if net["medium"] == "ppp"] == [
        "10.0.12.0/30", "10.0.14.0/30", "10.0.23.0/30", "10.0.34.0/30",
    ]
    assert campus["nodes"]["PC-A"]["ports"]["eth0"]["gateway"] == "192.168.10.1"
    assert campus["nodes"]["PC-B"]["ports"]["eth0"]["gateway"] == "192.168.20.1"
    assert campus["nodes"]["R2"]["ports"]["ppp23"]["mtu"] == 620
    assert campus["nodes"]["R3"]["ports"]["ppp23"]["mtu"] == 1500
    assert campus["nodes"]["R1"]["ports"]["ppp14"]["up"]
    assert not campus["links"]["L14"]["configuredUp"]
    assert campus["links"]["L14"]["initial"] == {"up": True, "epoch": 1}
    assert campus["warnings"] == []


def test_plan_is_read_only_and_stable_under_different_layouts():
    data = sample("campus.project.json")
    original = deepcopy(data)
    expected = plan(data)
    assert original == data
    for group in ("nodes", "links", "actions"):
        data[group].reverse()
    for node in data["nodes"]:
        node.update(x=0, y=0)
        node["ports"].reverse()
    data["programs"][0]["source"] = "raise RuntimeError('NEVER DISPLAY OR RUN')"
    assert plan(data) == expected
    assert "NEVER DISPLAY" not in json.dumps(expected)
    assert [e["epoch"] for e in expected["changes"]] == [1, 2, 3]
    assert [p["tMs"] for p in expected["packets"]] == list(range(250, 15000, 500))


def test_mask_experiment_preserves_host_input_without_changing_the_router():
    data = sample("direct.project.json")
    data["nodes"][0]["ports"][0]["bits"] = 16
    report = plan(data)
    assert report["nodes"]["PC-A"]["ports"]["eth0"]["bits"] == 16
    assert report["nodes"]["R1"]["ports"]["lan10"]["bits"] == 24
    assert report["networks"][0]["prefix"] == "192.168.10.0/24"
    assert any("/16" in warning for warning in report["warnings"])


def test_same_timestamp_actions_keep_array_order_and_skip_noops():
    data = sample("direct.project.json")
    data["actions"] = [dict(tMs=0, linkId="LA", up=value) for value in (True, False, False, True)]
    report = plan(data)
    assert report["links"]["LA"]["initial"] == {"up": True, "epoch": 0}
    assert [e["up"] for e in report["changes"]] == [False, True]
    assert [e["epoch"] for e in report["changes"]] == [1, 2]
    data["links"][0]["a"]["portId"] = "missing"
    with pytest.raises(WireError) as failure:
        plan(data)
    assert failure.value.path == "/links/0/a/portId"


def test_cli_can_check_without_importing_or_compiling_project_source(tmp_path, monkeypatch, capsysbinary):
    data = sample("campus.project.json")
    data["programs"][1]["source"] = "raise SystemExit('not run')"
    path = tmp_path / "我的校园网.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["netsim", "check", str(path)])
    assert main() == 0
    out, err = capsysbinary.readouterr()
    assert not err and json.loads(out) == plan(data)
    assert b"not run" not in out
    path.write_text("{}", encoding="utf-8")
    assert main() == 1
    out, err = capsysbinary.readouterr()
    assert not out and json.loads(err)["payload"]["code"] == "VERSION"


def test_rip_example_matches_all_published_slot_vectors():
    policies = load_programs(sample("campus.project.json"))
    assert policies["R1"]["rip"] is not policies["R2"]["rip"]
    for case in sample("policy-cases.json")["rip"]:
        assert check_rip(policies["R1"]["rip"], **case["inputs"]) == case["expected"]


class Marker:
    """A test instrument attached via the same callbacks a stack would use."""

    def __init__(self, ctx, bindings):
        self.ctx = ctx

    def on_start(self): pass
    def on_link(self, port_id, up): pass
    def on_frame(self, port_id, raw): pass
    def on_timer(self, key): pass
    def on_send(self, *args): pass


def measure(project, factory):
    registry = Registry()
    for kind in ("host", "switch", "router"):
        registry.register(kind, factory)
    result = simulate(project, load_programs(project), registry=registry)
    validate_message(dict(v=1, type="run.completed", runId="marker", payload=result))
    return result


def test_direct_four_physical_hops_and_single_clock():
    data = sample("direct.project.json")
    seen = []

    class Relay(Marker):
        def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
            assert (dst_ip, ip_bytes, ttl, df) == ("192.168.20.10", 1500, 64, False)
            self.ctx.send("eth0", bytes(ip_bytes + 18))

        def on_frame(self, port_id, raw):
            seen.append((self.ctx.node_id, port_id, self.ctx.now_ms))
            for other in self.ctx.ports:
                if other != port_id:
                    self.ctx.send(other, raw)

    result = measure(data, Relay)
    assert seen == [("S1", "p1", 313), ("R1", "lan10", 376), ("S2", "p1", 439), ("PC-B", "eth0", 502)]
    assert result["metrics"]["delivered"] == 0  # a physical RX is not an IP delivery


def test_campus_fault_beats_same_time_arrival_and_restore_precedes_timer():
    data = sample("campus.project.json")
    injections, notifications = [], []

    class Meter(Marker):
        def on_start(self):
            if self.ctx.node_id == "R1":
                for t in (0, 4948, 5000, 11000):
                    self.ctx.after(str(t), t - self.ctx.now_ms)

        def on_timer(self, key):
            self.ctx.send("ppp14", bytes(64))

        def on_link(self, port_id, up):
            assert self.ctx.ports[port_id].up == up
            notifications.append((self.ctx.now_ms, self.ctx.node_id, up))

        def on_send(self, flow_id, ordinal, packet_id, *args):
            injections.append((self.ctx.now_ms, ordinal, packet_id))

    result = measure(data, Meter)
    report = plan(data)
    assert result["initial"]["links"]["L14"] == report["links"]["L14"]["initial"]
    assert result["endMs"] == report["minEndMs"] == 17250
    assert notifications == [(t, n, up) for t, up in ((-2700, True), (5000, False), (11000, True))
                             for n in ("R1", "R4")]
    assert injections == [(p["tMs"], p["ordinal"], p["packetId"]) for p in report["packets"]]
    assert [sum(a <= t < b for t, _, _ in injections)
            for a, b in [(0, 5000), (5000, 11000), (11000, 17250)]] == [10, 12, 8]
    wire = [e for e in result["events"] if e["kind"] in ("RX", "WIRE_DROP")]
    assert [(e["tMs"], e["data"].get("reason")) for e in wire] == [
        (52, None), (5000, "link_changed_in_flight"), (5000, "link_down"), (11052, None),
    ]
    assert [e["data"]["epoch"] for e in wire] == [1, 1, 2, 3]
