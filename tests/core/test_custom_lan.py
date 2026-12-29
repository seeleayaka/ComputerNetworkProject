"""Backend checks for P0-00 and P0-07 on editable, non-preset LANs."""
from copy import deepcopy
import json

import pytest

from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service.app import sample
from netsim.wire import loads_json, validate_message, validate_project


FLOOD = dict(id="flood", slot="bridge", name="仅泛洪", revision=1, source="""class Program:
    def on_frame(self, ingress, frame, ports, fdb, now_ms):
        return dict(learn=False, outputs=[p for p in ports if p != ingress], reason="泛洪")
""")


def port(name, ip=None):
    return dict(id=name, medium="ethernet", mtu=1500, mac=None, ip=ip,
                bits=24 if ip else None, gateway=None)


def host(name, number, subnet=30):
    return dict(id=name, type="host", x=80 * number, y=20, bindings={},
                ports=[port("eth", f"192.168.{subnet}.{number}")])


def switch(name, x, program, *ports):
    return dict(id=name, type="switch", x=x, y=180, bindings={"bridge": program},
                ports=[port(p) for p in ports])


def cable(name, src, out, dst, incoming, delay=10):
    return dict(id=name, a=dict(nodeId=src, portId=out), b=dict(nodeId=dst, portId=incoming),
                rateKbps=1000, delayMs=delay, up=True)


def flow(source, target):
    return dict(id="transfer", source=source, target=target, startMs=250, intervalMs=1000,
                count=1, ipBytes=128, ttl=64, df=False)


def run(data):
    validate_project(data)
    result = simulate(data, load_programs(data))
    validate_message(dict(v=1, type="run.completed", runId="custom", payload=result))
    return result


def data_receivers(result, trace=None):
    # Select IPv4 by the EtherType in the actual transmitted bytes. ARP shares
    # the traceId of the datagram and must not count as the observer seeing it.
    frames = {e["data"]["frameId"] for e in result["events"]
              if e["kind"] == "TX" and (trace is None or e["traceId"] == trace)
              and bytes.fromhex(e["data"]["frameHex"])[12:14] == b"\x08\x00"}
    return [e["nodeId"] for e in result["events"]
            if e["kind"] == "RX" and e["data"]["frameId"] in frames]


def assert_delivery(result, path):
    metrics = result["metrics"]
    assert metrics["sent"] == metrics["delivered"] == 1
    assert metrics["lost"] == metrics["pending"] == metrics["fragments"] == 0
    packet, = metrics["packets"]
    delivery, = (e for e in result["events"] if e["kind"] == "DELIVER")
    assert packet["status"] == "delivered" and packet["reason"] is None
    assert delivery["traceId"] == packet["traceId"] and delivery["nodeId"] == path[-1]
    assert delivery["tMs"] == packet["doneMs"]
    assert packet["path"] == path


def test_32_devices_and_60_full_size_packets_share_one_output():
    data = sample("blank.project.json")
    learning, = sample("lan3.project.json")["programs"]
    data["programs"] = [learning]
    data["nodes"] = [switch("Hub", 300, learning["id"], *(f"p{i}" for i in range(31)))]
    for i in range(31):
        name = f"H{i:02}"
        data["nodes"].append(dict(host(name, i + 1), ports=[port("eth")]))
        data["links"].append(cable(f"L{i}", name, "eth", "Hub", f"p{i}", delay=5))
        if i < 30:
            data["flows"].append(dict(flow(name, "H30"), id=f"f{i:02}", ipBytes=1500,
                                      startMs=0, count=2, intervalMs=1))
    result = run(data)
    metrics = result["metrics"]
    assert metrics["delivered"] == metrics["sent"] == 60
    assert metrics["lost"] == metrics["pending"] == 0
    assert all(p["path"] == ["H" + p["flowId"][1:], "Hub", "H30"] for p in metrics["packets"])
    arrivals = [e["tMs"] for e in result["events"] if e["kind"] == "DELIVER"]
    # 1518 bytes at 1000 kbit/s occupies the common transmitter for 13 ms.
    assert len(arrivals) == 60 and all(b - a == 13 for a, b in zip(arrivals, arrivals[1:]))


def test_rewire_save_reload_and_replace_one_of_two_shared_bridge_bindings(tmp_path):
    data = sample("blank.project.json")
    learning, = sample("lan3.project.json")["programs"]
    data["programs"] = [learning, FLOOD]
    data["nodes"] = [
        *(host(f"H{i}", i) for i in range(1, 5)),
        switch("S1", 120, learning["id"], "a", "b", "uplink"),
        switch("S2", 280, learning["id"], "c", "old", "new", "uplink"),
    ]
    data["links"] = [
        cable("L1", "H1", "eth", "S1", "a"), cable("L2", "H2", "eth", "S1", "b"),
        cable("L3", "H3", "eth", "S2", "c"), cable("L4", "H4", "eth", "S2", "old"),
        cable("trunk", "S1", "uplink", "S2", "uplink"),
    ]
    data["flows"] = [flow("H1", "H4")]
    validate_project(data, for_run=False)
    data["links"][3]["b"]["portId"] = "new"
    saved = tmp_path / "双交换机.json"
    saved.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    reopened = loads_json(saved.read_text(encoding="utf-8"))
    assert reopened == data
    baseline = run(reopened)
    nodes = baseline["initial"]["nodes"]
    assert len(nodes) == 6 and len(baseline["initial"]["links"]) == 5
    assert nodes["S2"]["ports"]["new"]["up"] and not nodes["S2"]["ports"]["old"]["up"]
    assert nodes["S1"]["fdb"] == nodes["S2"]["fdb"] == []
    source, target = (nodes[key]["ports"]["eth"]["mac"] for key in ("H1", "H4"))

    def decisions(result):
        return {e["nodeId"]: e["data"] for e in result["events"] if e["kind"] == "SWITCH"
                and e["data"]["srcMac"] == source and e["data"]["dstMac"] == target}

    def learned(decision, switch_id):
        patch, = decision["patch"]
        assert patch["path"] == f"/nodes/{switch_id}/fdb"
        return {row["mac"]: row["portId"] for row in patch["value"]}

    normal = decisions(baseline)
    assert normal["S1"]["programId"] == normal["S2"]["programId"] == learning["id"]
    assert learned(normal["S1"], "S1") == {source: "a", target: "uplink"}
    assert learned(normal["S2"], "S2") == {source: "uplink", target: "new"}
    assert normal["S1"]["outputs"] == ["uplink"] and normal["S2"]["outputs"] == ["new"]
    assert data_receivers(baseline) == ["S1", "S2", "H4"]
    assert_delivery(baseline, ["H1", "S1", "S2", "H4"])

    changed = deepcopy(reopened)
    next(n for n in changed["nodes"] if n["id"] == "S1")["bindings"]["bridge"] = FLOOD["id"]
    flooded = run(changed)
    modified = decisions(flooded)
    assert modified["S1"]["programId"] == FLOOD["id"]
    assert not modified["S1"]["learn"] and "patch" not in modified["S1"]
    assert modified["S1"]["outputs"] == ["b", "uplink"]
    assert modified["S2"] == normal["S2"]
    assert sorted(data_receivers(flooded)) == ["H2", "H4", "S1", "S2"]
    assert_delivery(flooded, ["H1", "S1", "S2", "H4"])
    assert flooded["metrics"] == baseline["metrics"]
    assert run(reopened) == baseline


def test_lan3_only_the_second_udp_frame_from_a_to_b_is_compared():
    data = sample("blank.project.json")
    learning, = sample("lan3.project.json")["programs"]
    data["programs"] = [learning, FLOOD]
    s1 = switch("S1", 240, learning["id"], "p1", "p2", "p3")
    data["nodes"] = [host("A", 10, 1), host("B", 20, 1), host("C", 30, 1), s1]
    data["links"] = [cable(f"L{name}", name, "eth", "S1", f"p{i}")
                     for i, name in enumerate("ABC", 1)]
    data["flows"] = [flow("B", "A"), dict(flow("A", "B"), id="returning", startMs=1250)]
    baseline = run(data)
    s1["bindings"]["bridge"] = FLOOD["id"]
    flooded = run(data)
    assert flooded["metrics"] == baseline["metrics"]

    for result, outputs, recipients in (
        (baseline, ["p2"], ["S1", "B"]),
        (flooded, ["p2", "p3"], ["S1", "B", "C"]),
    ):
        packet = result["metrics"]["packets"][1]
        assert packet["flowId"] == "returning" and packet["path"] == ["A", "S1", "B"]
        events = [e for e in result["events"] if e["traceId"] == packet["traceId"]]
        assert data_receivers(result, packet["traceId"]) == recipients
        decision, = (e["data"] for e in events if e["kind"] == "SWITCH")
        assert decision["ingress"] == "p1" and decision["outputs"] == outputs
        assert [e["nodeId"] for e in events if e["kind"] == "DELIVER"] == ["B"]
        assert [e["data"]["reason"] for e in events if e["kind"] == "DROP"] == (
            ["mac_filter"] if result is flooded else [])


@pytest.mark.parametrize(("main_delay", "branch_delay", "receivers"), [
    (10, 90, ["Hub", "Reader", "Arm", "Leaf", "Observer"]),
    (90, 10, ["Hub", "Arm", "Leaf", "Observer", "Reader"]),
])
def test_flood_on_a_longer_side_branch_cannot_replace_the_delivery_path(
        main_delay, branch_delay, receivers):
    data = sample("blank.project.json")
    data["programs"] = [FLOOD]
    data["nodes"] = [
        host("Sender", 7), host("Reader", 9), host("Observer", 11),
        switch("Hub", 40, "flood", "a", "b", "side"),
        switch("Arm", 160, "flood", "in", "out"),
        switch("Leaf", 280, "flood", "in", "out"),
    ]
    data["links"] = [
        cable("ingress", "Sender", "eth", "Hub", "a"),
        cable("egress", "Hub", "b", "Reader", "eth", delay=main_delay),
        cable("side", "Hub", "side", "Arm", "in", delay=branch_delay),
        cable("far", "Arm", "out", "Leaf", "in"),
        cable("tap", "Leaf", "out", "Observer", "eth"),
    ]
    data["flows"] = [flow("Sender", "Reader")]
    result = run(data)
    assert data_receivers(result) == receivers
    assert_delivery(result, ["Sender", "Hub", "Reader"])
