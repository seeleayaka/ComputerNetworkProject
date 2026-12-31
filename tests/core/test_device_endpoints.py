"""Local endpoints share codecs with transit traffic and never infer L3 addresses."""
from copy import deepcopy

import pytest

from netsim.core.plan import plan
from netsim.hardware.observe import verify_project
from netsim.service import files, planning
from netsim.wire import WireError, validate_message, validate_project
from tests.core.test_custom_lan import flow
from tests.core.test_explicit import campus
from tests.core.test_lab import rows, run
from tests.core.test_workspace import archive


def traffic(a="PC-A", b="R1", out=None, end="lan10"):
    p = campus()
    p["lab"].update(layer="transport", enabled=["ethernet", "bridge", "arp", "ipv4", "ppp", "rip", "udp"])
    f = flow(a, b)
    f.update(sourcePortId=out, targetPortId=end, startMs=1200)
    p["flows"] = [f]
    return p


@pytest.mark.parametrize("src,dst,out,inside", [
    ("PC-A", "R1", None, "lan10"), ("R1", "PC-A", "lan10", None),
    ("R1", "R2", "ppp12", "ppp12"), ("R1", "R4", "ppp12", "lan20"),
    ("R1", "PC-B", "ppp12", None),
])
def test_router_endpoints_and_transit_are_distinct(src, dst, out, inside):
    p = traffic(src, dst, out, inside)
    p["flows"][0]["traffic"] = dict(kind="udp", srcPort=7600, dstPort=8800, payload="ab" * 100)
    r = run(p)
    delivered, = rows(r, "DELIVER")
    assert delivered["nodeId"] == dst and rows(r, "SEND")[0]["portId"] == (out or "eth0")
    assert [(e["nodeId"], e["data"]["role"]) for e in rows(r, "PROTOCOL")
            if e["traceId"] == "packet-1" and e["data"]["protocol"] == "udp"] == [(src, "send"), (dst, "receive")]
    assert all(e["nodeId"] not in (src, dst) for e in rows(r, "FORWARD"))
    if inside:
        assert delivered["data"]["dst"] == r["initial"]["nodes"][dst]["ports"][inside]["ip"]


def test_routed_source_honors_egress_and_never_borrows_a_second_interface():
    p = traffic("R1", "PC-B", "lan10", None)
    assert rows(run(p), "LOST")[0]["data"]["reason"] == "route_egress_mismatch"
    p["flows"][0]["sourcePortId"] = "ppp12"
    p["flows"][0]["traffic"] = dict(kind="ipv4", protocol=253, payload="a5" * 108)
    assert len(rows(run(p), "DELIVER")) == 1
    p["nodes"][2]["ports"][1]["ip"] = None
    blocked, = rows(run(p), "BLOCKED")
    assert (blocked["nodeId"], blocked["portId"]) == ("R1", "ppp12")


def test_ppp_reassembly_is_checked_against_the_actual_bytes():
    p = traffic("R1", "R2", "ppp12", "ppp12")
    p["nodes"][2]["ports"][1]["mtu"] = 80
    p["lab"]["enabled"].remove("rip")
    r = run(p)
    assert len(rows(r, "SPLIT")) == len(rows(r, "REASSEMBLED")) == 1
    assert len(rows(r, "DELIVER")) == 1 and r["metrics"]["fragments"] == 2
    first = rows(r, "TX")[0]["data"]
    first["frameHex"] = "00" + first["frameHex"][2:]
    with pytest.raises(WireError):
        validate_message(dict(v=1, type="run.completed", runId="tamper", payload=r))


def test_manual_outer_mac_and_inner_ip_are_independent_and_frozen():
    p = traffic("PC-A", "PC-B", None, None)
    port = p["nodes"][0]["ports"][0]
    port.update(gateway=None, mtu=80)
    assert rows(run(p), "LOST")[0]["data"]["reason"] == "no_gateway"
    task = p["flows"][0]
    mac = plan(p)["nodes"]["R1"]["ports"]["lan10"]["mac"]
    task.update(dstMac=mac, ttl=17)
    pristine = deepcopy(p)
    record = archive(dict(snapshot=files.migrate(p), planId="current"))
    result = files.open_file({"file": record})["message"]["payload"]
    assert result["metrics"]["delivered"] == 1 and result["metrics"]["fragments"] == 2
    sent, = rows(result, "SEND")
    assert sent["data"]["dstMac"] == mac and sent["data"]["dst"] == "192.168.20.10"
    tx = next(e for e in rows(result, "TX") if e["nodeId"] == "PC-A")
    raw = bytes.fromhex(tx["data"]["frameHex"])
    assert raw[:6].hex(":") == mac and raw[22] == 17 and raw[30:34] == bytes((192, 168, 20, 10))
    assert not any(e["nodeId"] == "PC-A" and e["data"]["op"] == "request" for e in rows(result, "ARP"))
    assert any(e["nodeId"] == "R4" and e["data"]["op"] == "request" for e in rows(result, "ARP"))
    assert rows(result, "SPLIT")[0]["data"]["route"] is None and p == pristine
    task["dstMac"] = "02:ff:ff:ff:ff:fe"
    assert not rows(run(p), "DELIVER")
    with pytest.raises(WireError):
        verify_project(p, result)
    task["dstMac"] = mac
    p["nodes"][-1]["ports"][0]["ip"] = None
    assert rows(run(p), "BLOCKED")[0]["nodeId"] == "PC-B"


def test_missing_ppp_and_no_binding_do_not_prevent_other_layers():
    p = campus()
    for node in p["nodes"]:
        if node["type"] != "router":
            continue
        node.pop("bindings")
        for port in node["ports"]:
            port.update(ip=None, bits=None)
    p["lab"]["enabled"] += ["ethernet", "bridge"]
    p["lab"]["inputs"] = [dict(id="F1", nodeId="PC-A", portId="eth0", startMs=0, intervalMs=1, count=1,
                                body=dict(kind="ethernet", dst="ff:ff:ff:ff:ff:ff", etherType=34997, payload="42"))]
    req = dict(snapshot=files.migrate(p), planId="current")
    info = planning.prepare(req)
    assert any(b["protocol"] == "rip" and b["mode"] == "unbound" for b in info["bindings"])
    result = run(p)
    assert not rows(result, "RIP_TX") and rows(result, "LAB_OUTPUT")[0]["nodeId"] == "R1"
    assert any("R1 · ppp12" in w for w in result["warnings"])
    p["nodes"][2]["ports"][1].update(ip="10.0.12.1", bits=30)
    with pytest.raises(WireError, match="绑定"):
        validate_project(p)


@pytest.mark.parametrize("change", [
    {"targetPortId": None}, {"sourcePortId": "lan10"}, {"targetPortId": "ghost"},
    {"target": "S1", "targetPortId": "p1"}, {"traffic": {"kind": "echo", "reply": True}},
])
def test_invalid_role_medium_and_endpoint_selection_are_preflight_errors(change):
    p = traffic()
    p["flows"][0].update(change)
    p["lab"]["enabled"].append("icmp")
    with pytest.raises(WireError):
        validate_project(p)


def test_ideal_udp_delivery_targets_the_selected_ip_without_fabricating_ethernet():
    p = traffic("R1", "R2", "ppp12", "ppp23")
    p["lab"]["enabled"] = ["udp"]
    result = run(p)
    delivered, = rows(result, "DELIVER")
    assert delivered["portId"] == "ppp23" and delivered["data"]["dst"] == "10.0.23.1"
    assert rows(result, "HANDOFF") and not rows(result, "TX")
    p["flows"][0]["dstMac"] = "02:00:00:00:00:03"
    with pytest.raises(WireError, match="外层"):
        validate_project(p)
