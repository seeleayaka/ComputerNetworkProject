"""Per-device settings, service timers, and repeatable one-parameter changes."""
from copy import deepcopy

import pytest

from netsim.service import files, planning
from netsim.service.comparison import compare
from netsim.wire import WireError, validate_project
from tests.core.test_controls import PROTOCOL, udp, with_commands
from tests.core.test_explicit import campus
from tests.core.test_lab import rows, run
from tests.core.test_workspace import archive


def queries(r, node="A"):
    return [e["tMs"] for e in rows(r, "ARP") if e["nodeId"] == node
            and e["data"]["op"] == "request" and e["data"]["outcome"] == "sent"]


def test_explicit_queries_hit_the_wire_even_after_learning_and_do_not_invent_entries():
    p = udp()
    q = dict(id="ask", nodeId="A", portId="eth", startMs=10, intervalMs=100, count=2,
             body={"kind": "arp", "targetIp": "192.0.2.2"})
    p["lab"]["inputs"] = [q]
    r = run(p)
    assert queries(r) == [10, 110]
    assert len(rows(r, "DELIVER")) == 2
    assert [e["tMs"] for e in rows(r, "ARP") if e["data"]["outcome"] == "hit"] == [250, 650]
    p["links"][1]["up"] = False
    r = run(p)
    assert not any(e["data"]["outcome"] == "learned" for e in rows(r, "ARP"))
    assert not rows(r, "DELIVER")


def test_retry_timers_have_real_effects_and_cancel_after_a_reply():
    p = udp()
    p["links"][1]["up"] = False
    p["runtime"]["devices"] = {"A": {"arp": {"timeoutMs": 100, "retries": 2}}}
    p["flows"][0]["count"] = 1
    r = run(p)
    assert queries(r) == [250, 350, 450]
    assert [e["tMs"] for e in rows(r, "ARP") if e["data"]["outcome"] == "retry"] == [350, 450]
    assert [e["tMs"] for e in rows(r, "ARP") if e["data"]["outcome"] == "timeout"] == [550]
    assert not rows(r, "DELIVER")
    p["actions"] = [dict(linkId="LB", up=True, tMs=320)]
    r = run(p)
    assert queries(r) == [250, 350] and len(rows(r, "DELIVER")) == 1
    assert not any(e["data"]["outcome"] == "timeout" for e in rows(r, "ARP"))


@pytest.mark.parametrize("mode,metric", [("poison", 16), ("omit", None), ("off", 2)])
def test_builtin_advertisement_modes_only_apply_to_one_router(mode, metric):
    p = campus()
    p["runtime"]["devices"] = {"R2": {"rip": {"reverseMode": mode, "triggeredUpdates": False}}}
    r = run(p)
    rows2 = [e for e in rows(r, "RIP_TX") if e["nodeId"] == "R2"]
    assert set(e["tMs"] for e in rows2) == {2000, 4000, 6000}
    assert any(0 < e["tMs"] < 2000 for e in rows(r, "RIP_TX") if e["nodeId"] == "R3")
    entry = next((row for e in rows2 if e["portId"] == "ppp12" and e["tMs"] == 2000
                  for row in e["data"]["entries"] if row["prefix"] == "192.168.10.0/24"), None)
    assert (entry and entry["metric"]) == metric


def test_neighbor_aging_uses_the_last_actual_update():
    p = campus()
    p["runtime"].update(devices={"R2": {"rip": {"triggeredUpdates": False, "timeoutMs": 1100, "garbageMs": 1000}}},
                        controls=[dict(PROTOCOL, nodeId="R1", protocol="rip", tMs=250)])
    r = run(p)
    changes = [e for e in rows(r, "ROUTE") if e["nodeId"] == "R2" and e["data"]["prefix"] == "192.168.10.0/24"]
    assert [(e["tMs"], (e["data"]["after"] or {}).get("metric")) for e in changes] == [
        (52, 2), (1152, 16), (2152, None)]


def test_configuration_defaults_changes_and_reset_stay_local():
    p = campus()
    p["settings"]["periodMs"] = 3000
    p["runtime"]["devices"] = {"R1": {"rip": {"periodMs": 2000, "interfaces": {"ppp14": "passive"}}},
                               "R2": {"rip": {"periodMs": 3000}}, "PC-A": {"arp": {"ageMs": 30000}}}
    request = with_commands(p)
    original = deepcopy(request)
    profiles = planning.prepare(request)["configurations"]
    assert profiles["R1"]["changed"] == 2 and profiles["R2"]["changed"] == 0
    assert profiles["R1"]["advancedChanged"] == 1 and profiles["R2"]["advancedChanged"] == 0
    period = next(x for x in profiles["R2"]["fields"] if x["key"] == "rip.periodMs")
    assert not period["inherited"] and period["value"] == 3000
    assert profiles["PC-A"]["changed"] == 1
    assert request == original
    del request["snapshot"]["project"]["runtime"]["devices"]["R1"]
    reset = planning.prepare(request)["configurations"]
    assert not reset["R1"]["changed"] and reset["R2"] == profiles["R2"] and reset["PC-A"] == profiles["PC-A"]


def test_inferred_rip_starts_only_the_chosen_router_even_if_another_has_a_saved_period():
    p = campus()
    del p["lab"]
    p["runtime"]["devices"] = {"R1": {"rip": {"enabled": True}}, "R2": {"rip": {"periodMs": 1300}}}
    req = with_commands(p)
    original = deepcopy(req)
    info = planning.prepare(req)
    assert info["project"]["runtime"]["ripDefaultEnabled"] is False
    assert {v["nodeId"] for v in info["bindings"] if v["protocol"] == "rip"} == {"R1"}
    profile = info["configurations"]["R2"]
    enabled = next(f for f in profile["fields"] if f["key"] == "rip.enabled")
    assert not enabled["value"] and enabled["inherited"] and not enabled["changed"]
    assert profile["advancedChanged"] == 1
    record = archive(req)
    result = record["message"]["payload"]
    assert [(e["nodeId"], e["tMs"]) for e in rows(result, "RIP_TX")] == [("R1", 0), ("R1", 2000)]
    assert not rows(result, "RIP_RX") and not rows(result, "SEND")
    assert files.open_file(dict(file=record))["project"] == info["project"] and req == original
    del p["runtime"]["devices"]["R1"]
    assert "rip" not in planning.prepare(with_commands(p))["project"]["lab"]["enabled"]
    p["runtime"]["ripDefaultEnabled"] = True
    assert {e["nodeId"] for e in rows(archive(with_commands(p))["message"]["payload"], "RIP_TX")} == {
        "R1", "R2", "R3", "R4"}


def test_inactive_router_does_not_require_a_receive_binding_or_accept_simulated_enable():
    p = campus()
    p["runtime"].update(ripDefaultEnabled=False, devices={"R1": {"rip": {"enabled": True}}})
    for node in p["nodes"]:
        if node["type"] == "router" and node["id"] != "R1":
            node.pop("bindings")
    assert {e["nodeId"] for e in rows(run(p), "RIP_TX")} == {"R1"}
    with pytest.raises(WireError, match="选配"):
        planning.prepare(with_commands(p, dict(PROTOCOL, nodeId="R2", protocol="rip", enabled=True)))
    p["runtime"]["ripDefaultEnabled"] = 1
    with pytest.raises(WireError):
        validate_project(p)


def test_device_parameter_batches_are_independent_and_compare_in_either_order():
    req = dict(snapshot=files.migrate(campus()), planId="current")
    values = [1000, 3000]
    variable = "device.R1.rip.periodMs"
    batch = planning.batch(dict(request=req, variable=variable, values=values))
    saved = []
    for group in batch["groups"]:
        request = dict(req, variation=dict(variable=variable, value=group["value"]))
        record = archive(request)
        assert record["message"]["payload"]["inputDigest"] == group["inputDigest"]
        saved.append(record)
    baseline = archive(req)
    for left, right in [(baseline, saved[1]), (saved[0], baseline), tuple(saved)]:
        diff = compare(dict(left=left, right=right))
        assert diff["singleVariable"] and diff["variable"]["id"] == variable
    assert "devices" not in req["snapshot"]["project"]["runtime"]
    inherited = archive(dict(req, variation=dict(variable="settings.periodMs", value=3000)))
    diff = compare(dict(left=baseline, right=inherited))
    assert diff["singleVariable"] and diff["variable"]["id"] == "settings.periodMs"


@pytest.mark.parametrize("group,key,value", [
    ("arp", "retries", 6), ("arp", "retries", True), ("rip", "reverseMode", "unsafe"),
    ("rip", "triggeredUpdates", 1), ("rip", "timeoutMs", 500), ("rip", "garbageMs", 60001),
])
def test_configuration_types_and_limits_are_enforced(group, key, value):
    p = campus()
    p["runtime"]["devices"] = {"R1": {group: {key: value}}}
    with pytest.raises(WireError):
        validate_project(p)
