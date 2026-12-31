"""Regression cases for the opt-in explicit network and the unmodified v1 path."""
from copy import deepcopy

import pytest

from netsim.core.plan import plan
from netsim.hardware.observe import verify_project
from netsim.wire import WireError, validate_project
from netsim.wire.calls import input_digest
from tests.core.test_custom_lan import flow
from tests.core.test_lab import lab, rows, run, sample


def campus():
    p = sample("campus.project.json")
    p.update(flows=[], actions=[], runtime={"addressing": "explicit"},
             lab=dict(layer="network", enabled=["ipv4", "rip", "ppp"], inputs=[], endMs=7000))
    p["settings"] = dict(periodMs=2000, coldArp=True, warmupMs=0, captureInputs=True, captureBuiltins=True)
    return p


def network():
    p = lab()
    p["lab"].update(layer="transport", enabled=["ethernet", "arp", "ipv4", "bridge", "udp"])
    p.update(runtime=dict(addressing="explicit"), flows=[flow("A", "B")])
    return p


def test_missing_ipv4_blocks_only_the_affected_input():
    p = network()
    p["nodes"][0]["ports"][0]["bits"] = 24
    saved = deepcopy(p)
    preview = plan(p)
    assert "A · eth" in preview["warnings"][0]
    assert not preview["networks"]
    r = run(p)
    assert p == saved
    assert [e["nodeId"] for e in rows(r, "LAB_OUTPUT")] == ["B", "A", "B"]
    assert r["metrics"]["sent"] == 0 and not rows(r, "SEND")
    blocked, = rows(r, "BLOCKED")
    assert (blocked["tMs"], blocked["nodeId"], blocked["portId"]) == (250, "A", "eth")
    blocked["nodeId"] = "B"
    with pytest.raises(WireError):
        verify_project(p, r)
    del p["runtime"]
    assert run(p)["metrics"]["delivered"] == 1


def test_explicit_policy_never_adds_a_gateway_or_inherits_a_mask():
    p = campus()
    host = p["nodes"][0]["ports"][0]
    host["gateway"] = None
    info = plan(p)["nodes"]["PC-A"]["ports"]["eth0"]
    assert info["gateway"] is None and info["ip"] == host["ip"]
    host["bits"] = None
    info = plan(p)["nodes"]["PC-A"]["ports"]["eth0"]
    assert info["ip"] is info["bits"] is None and host["ip"]
    legacy = deepcopy(p)
    legacy.pop("runtime")
    assert plan(legacy)["nodes"]["PC-A"]["ports"]["eth0"]["gateway"] == "192.168.10.1"
    assert input_digest(p) != input_digest(legacy)


def test_rip_without_addresses_never_starts_hidden_traffic():
    p = campus()
    for node in p["nodes"]:
        for port in node["ports"]:
            port.update(ip=None, bits=None, gateway=None)
    r = run(p)
    assert r["warnings"] and not r["events"] and r["metrics"]["sent"] == 0


def test_rip_per_router_period_and_unidirectional_participation():
    p = campus()
    next(link for link in p["links"] if link["id"] == "L14")["up"] = True
    rip = dict(periodMs=3000, interfaces={"ppp12": "passive", "ppp14": "active"})
    p["runtime"]["devices"] = {"R1": {"rip": rip}}
    r = run(p)
    tx = [(e["tMs"], e["nodeId"], e["portId"]) for e in rows(r, "RIP_TX")]
    assert tx and all(port for _, _, port in tx)
    assert all((ms, "R1", "ppp14") in tx for ms in (0, 3000, 6000))
    assert (2000, "R1", "ppp14") not in tx and (2000, "R4", "ppp14") in tx
    assert not any(node == "R1" and port == "ppp12" for _, node, port in tx)
    assert any(e["nodeId"] == "R1" and e["portId"] == "ppp12" for e in rows(r, "RIP_RX"))
    rip["interfaces"]["ppp12"] = "off"
    assert not any(e["nodeId"] == "R1" and e["portId"] == "ppp12" for e in rows(run(p), "RIP_RX"))
    rip["enabled"] = False
    r = run(p)
    assert not any(e["nodeId"] == "R1" and e["kind"].startswith("RIP_") for e in r["events"])
    assert any(e["nodeId"] == "R1" and e["data"]["after"]["direct"] for e in rows(r, "ROUTE"))


@pytest.mark.parametrize("key,config", [
    ("R3", {"rip": {"periodMs": 999}}), ("R3", {"rip": {"enabled": 1}}),
    ("PC-A", {"rip": {"periodMs": 2000}}), ("S1", {"arp": {"ageMs": 20}}),
    ("R1", {"rip": {"interfaces": {"lan10": "active"}}}), ("R5", {}),
    ("PC-A", {"arp": {"timeoutMs": 0}}), ("PC-A", {"arp": {"ageMs": 120001}}),
])
def test_invalid_options_locate_the_configuration(key, config):
    p = campus()
    p["runtime"]["devices"] = {key: config}
    with pytest.raises(WireError) as exc:
        validate_project(p)
    assert exc.value.path.startswith("/runtime/devices/")


def test_arp_settings_affect_only_the_actual_owner():
    p = network()
    p["lab"]["inputs"] = []
    for i, node in enumerate(p["nodes"][:2]):
        node["ports"][0].update(ip=f"192.0.2.{i + 1}", bits=24)
    p["runtime"]["devices"] = {"A": {"arp": {"ageMs": 80, "timeoutMs": 50}}}
    events = rows(run(p), "ARP")
    learned, = [e for e in events if e["nodeId"] == "A" and e["data"]["outcome"] == "learned"]
    expired, = [e for e in events if e["data"]["op"] == "expire"]
    assert expired["nodeId"] == "A" and expired["tMs"] == learned["tMs"] + 80
    p["links"][1]["up"] = False
    events = rows(run(p), "ARP")
    assert any(e["tMs"] == 300 and e["data"]["outcome"] == "timeout" for e in events)


def test_conflicting_cable_controls_and_implicit_warmup_are_rejected():
    p = network()
    p["actions"] = [dict(tMs=40, linkId="LA", up=v) for v in (False, True)]
    with pytest.raises(WireError, match="相反动作"):
        validate_project(p)
    p.update(actions=[])
    p["settings"].update(warmupMs=2000, coldArp=False)
    with pytest.raises(WireError, match="空缓存"):
        validate_project(p)
