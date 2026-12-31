"""Endpoint scope is based on observed receptions at the current cursor."""
from copy import deepcopy

import pytest

from netsim.runner.provider import local_provider
from netsim.service.observations import observe
from tests.core.lab_cases import cases
from tests.core.test_call_evidence import project
from tests.core.test_controls import udp
from tests.core.test_explicit import campus
from tests.core.test_lab import frame, lab, mac, rows
from tests.core.test_observations import pair
from tests.core.test_service import loopback, session
from tests.core.test_workspace import post, run_live


def vlan_pair(allowed):
    p = project("28-vlan-10")
    for node, key in zip(p["nodes"][:2], "AB"):
        node["ports"][0].update(mac=mac(key), ip=None, bits=None, gateway=None)
    p["lab"]["inputs"] = [frame("east", 20, "East", "B"), frame("west", 200, "West", "A")]
    p["nodes"][-1]["vlan"]["ports"]["trunk"]["vlans"] = [10, 20] if allowed else [20]
    return p


def test_vlan_trunk_requires_two_independent_receptions_and_learns_on_each_attempt():
    b = pair(vlan_pair(False))
    broken = observe(b)
    before = deepcopy(b)
    assert all(not port["ip"] for node in broken["state"]["nodes"].values() for port in node["ports"].values())
    assert not broken["communication"]["highest"]
    east, west = broken["communication"]["attempts"]
    assert east["status"] == west["status"] == "unconfirmed"
    events = b["message"]["payload"]["events"]
    reasons = [events[row["dropSeqs"][0] - 1] for row in (east, west)]
    assert reasons[0]["portId"] == "trunk" and "VLAN" in reasons[0]["data"]["reason"]
    assert reasons[1]["data"]["reason"] == "vlan_no_egress"
    assert all(broken["state"]["nodes"][n]["fdb"] for n in ("Left", "Right"))
    assert broken["totals"]["lost"] == 0 and not broken["counts"]["LAB_OUTPUT"]
    fixed = pair(vlan_pair(True))
    report = observe(fixed)["communication"]
    assert [k["status"] for k in report["attempts"]] == ["received", "received"]
    received = report["highest"]
    assert [(k["source"]["nodeId"], k["target"]["nodeId"]) for k in received] == [
        ("East", "West"), ("West", "East")]
    assert all(k["layer"] == "link" and k["scope"] == "traffic" for k in received)
    one = observe(dict(fixed, seq=received[0]["seq"]))["communication"]
    assert len(one["attempts"]) == 1 and one["highest"] == received[:1]
    assert not observe(dict(fixed, seq=received[0]["seq"] - 1))["communication"]["highest"]
    assert b == before


def test_flood_copy_drop_is_not_loss_and_never_verifies_bystander():
    b = pair(lab())
    data = observe(b)["communication"]
    first = data["attempts"][0]
    assert first["status"] == "received" and first["dropSeqs"] and first["receiptSeqs"]
    c = observe(dict(b, nodeId="C"))["communication"]
    assert not c["highest"] and [item["id"] for item in c["attempts"]] == ["first"]
    for item in data["highest"]:
        assert item["layer"] == "link" and "C" not in (item["source"]["nodeId"], item["target"]["nodeId"])


def test_control_learning_handoff_and_forwarding_have_separate_scopes():
    routing = observe(pair(campus()))["communication"]
    assert not routing["attempts"] and routing["highest"]
    assert {r["scope"] for r in routing["highest"]} == {"routing"}
    samples = dict(cases())
    arp = observe(pair(samples["25-arp"]))["communication"]
    assert {r["scope"] for r in arp["highest"]} == {"resolution"}
    assert arp["attempts"][0]["status"] == "resolved"
    handoff = observe(pair(samples["19-temperature"]))["communication"]
    assert handoff["attempts"][0]["handoffSeqs"] and handoff["highest"][0]["scope"] == "handoff"
    fragmented = observe(pair(samples["31-ipv4-loss"]))["communication"]
    assert fragmented["attempts"][0]["status"] == "lost"
    assert all(r["scope"] != "traffic" for r in fragmented["highest"])
    ack = observe(pair(samples["34-tcp-retry"]))["communication"]["attempts"][0]
    assert ack["status"] == "delivered" and ack["dropSeqs"]
    p = udp()
    p["nodes"][1]["ports"][0].update(ip=None, bits=None)
    blocked = observe(pair(p))["communication"]
    assert not blocked["highest"] and all(k["status"] == "blocked" for k in blocked["attempts"])


@pytest.mark.parametrize("key", ["27-echo", "36-web-session", "37-mailbox"])
def test_actual_return_is_not_exposed_at_first_delivery(key):
    b = pair(dict(cases())[key])
    report = observe(b)["communication"]
    first = report["attempts"][0]
    assert first["returnSeqs"] and first["receiptSeqs"][0] < first["returnSeqs"][0]
    partial = observe(dict(b, seq=first["terminalSeq"], traceId=first["traceId"]))["communication"]
    assert len(partial["attempts"]) == 1 and not partial["attempts"][0]["returnSeqs"]
    assert all(h["seq"] <= first["terminalSeq"] for h in partial["highest"])


def test_live_vlan_repair_is_a_cold_run_and_never_changes_old_observations():
    with loopback(True, local_provider()), session() as ws:
        p = vlan_pair(False)
        first = dict(project=p, message=run_live(ws, "trunk", p))
        receipt = post("observe", first)
        assert not receipt["communication"]["highest"]
        q = vlan_pair(True)
        second = dict(project=q, message=run_live(ws, "repair", q))
        assert len(rows(second["message"]["payload"], "LAB_OUTPUT")) == 2
        assert len(post("observe", second)["communication"]["highest"]) == 2
        assert post("observe", first) == receipt
