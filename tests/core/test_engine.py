"""Full-stack scenarios against actual policy callbacks and encoded LAN frames."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.runner.replay import Replay, Trace
from netsim.service.app import message, sample
from netsim.wire import WireError

FLOOD = """class Program:
    def on_frame(self, ingress, frame, ports, fdb, now_ms):
        return {"learn": False, "outputs": [p for p in ports if p != ingress], "reason": "flood"}
"""


def run(project):
    before = deepcopy(project)
    result = simulate(project, load_programs(project))
    assert project == before
    message("run.completed", "test", **result)
    return result


def events(result, kind):
    return [e for e in result["events"] if e["kind"] == kind]


def observations(result, host):
    tx = {e["data"]["frameId"]: bytes.fromhex(e["data"]["frameHex"]) for e in events(result, "TX")}
    return [e["tMs"] for e in events(result, "RX")
            if e["nodeId"] == host and tx[e["data"]["frameId"]][12:14] == bytes.fromhex("0800")]


def test_actual_bytes_and_parent_order_match_reviewed_example():
    project = sample("lan3.project.json")
    result = run(project)
    expected = sample("run.completed.json")["payload"]
    assert result["build"] == "d2-lan-probe"
    assert result["initial"] == expected["initial"]
    assert [e["data"]["frameHex"] for e in events(result, "TX")] == [
        e["data"]["frameHex"] for e in events(expected, "TX")
    ]
    assert [(e["kind"], e["tMs"], e["nodeId"], e["parentSeq"]) for e in result["events"]] == [
        (e["kind"], e["tMs"], e["nodeId"], e["parentSeq"]) for e in expected["events"]
    ]
    assert [p["doneMs"] for p in result["metrics"]["packets"]] == [318, 1274]
    assert [p["path"] for p in result["metrics"]["packets"]] == [["B", "S1", "A"], ["A", "S1", "B"]]
    assert all(e["data"]["programId"] == "bridge-learn-v1" for e in events(result, "SWITCH"))
    assert all(e["data"]["patch"][0]["path"] == "/nodes/S1/fdb" for e in events(result, "SWITCH"))
    assert result["endMs"] == 3750


def test_edit_only_program_changes_observers_not_delivery_or_accounting():
    project = sample("lan3.project.json")
    baseline = run(project)
    project["programs"][0]["source"] = FLOOD
    changed = run(project)
    assert observations(baseline, "C") == []
    assert observations(changed, "C") == [318, 1274]
    assert observations(changed, "A") == [318]
    assert observations(changed, "B") == [1274]
    assert changed["metrics"] == baseline["metrics"]
    assert [e["data"]["reason"] for e in events(changed, "DROP") if e["nodeId"] == "C"] == [
        "mac_filter", "mac_filter", "mac_filter",
    ]
    assert all(e["data"]["learn"] is False for e in events(changed, "SWITCH"))


def test_reordered_input_repeated_runs_and_moving_nodes_do_not_change_replay():
    project = sample("lan3.project.json")
    result = run(project)
    for group in ("nodes", "links", "flows"):
        project[group].reverse()
    for node in project["nodes"]:
        node["x"] = -100
        node["ports"].reverse()
    assert run(project) == result == run(project)


def test_automatic_addresses_and_direct_cable_no_switch_no_program():
    project = sample("lan3.project.json")
    project["nodes"] = project["nodes"][:2]
    project["programs"] = []
    for node in project["nodes"]:
        node["ports"][0].update(mac=None, ip=None, bits=None)
    project["links"] = [dict(project["links"][0], b=project["links"][1]["a"])]
    result = run(project)
    assert [p["path"] for p in result["metrics"]["packets"]] == [["B", "A"], ["A", "B"]]
    assert [p["doneMs"] for p in result["metrics"]["packets"]] == [284, 1262]
    assert not events(result, "SWITCH")


def test_multiple_waiters_one_arp_exchange_and_distinct_packet_ids():
    project = sample("lan3.project.json")
    project["flows"] = [dict(project["flows"][0], count=3, intervalMs=1)]
    result = run(project)
    assert len([e for e in events(result, "ARP") if e["data"]["outcome"] == "sent"]) == 2
    assert [e["data"]["packetId"] for e in events(result, "SEND")] == [1, 2, 3]
    assert [e["traceId"] for e in events(result, "SEND")] == [e["traceId"] for e in events(result, "DELIVER")]
    assert [p["doneMs"] for p in result["metrics"]["packets"]] == [318, 320, 322]
    assert all(p["path"] == ["B", "S1", "A"] for p in result["metrics"]["packets"])


def test_same_time_flows_sorted_and_link_actions_before_injection():
    project = sample("lan3.project.json")
    for flow in project["flows"]:
        flow["startMs"] = 50
    project["actions"] = [{"linkId": "LB", "tMs": 50, "up": False}] * 2
    result = run(project)
    assert result["events"][0]["kind"] == "LINK"
    assert [e["data"]["epoch"] for e in events(result, "LINK")] == [1]
    assert [e["data"]["flowId"] for e in events(result, "SEND")] == ["flow-A-B", "flow-B-A"]
    assert len(events(result, "WIRE_DROP")) == 1
    assert len(events(result, "LOST")) == result["metrics"]["lost"] == 2


def test_disconnect_on_arrival_then_reopen_late_copy_cannot_deliver():
    project = sample("lan3.project.json")
    project["actions"] = [dict(tMs=t, linkId="LA", up=state) for t, state in [(318, False), (319, True)]]
    result = run(project)
    assert [e["data"]["epoch"] for e in events(result, "LINK")] == [1, 2]
    assert [e["data"]["reason"] for e in events(result, "WIRE_DROP")] == ["link_changed_in_flight"]
    assert [p["status"] for p in result["metrics"]["packets"]] == ["lost", "delivered"]
    assert result["metrics"]["packets"][0]["reason"] == "link_changed_in_flight"
    assert any(e["data"]["reason"] == "fdb_link_down" for e in events(result, "DROP"))


def test_packet_queue_drains_past_observation_window():
    project = sample("lan3.project.json")
    project["links"][1]["rateKbps"] = 1
    project["flows"] = [dict(project["flows"][0], ipBytes=1500)]
    result = run(project)
    assert result["metrics"]["delivered"] == 1
    assert result["endMs"] == result["metrics"]["packets"][0]["doneMs"] > 2750


def test_unused_fault_warns_and_long_queue_hits_explicit_ceiling():
    project = sample("lan3.project.json")
    project["settings"]["dropOnce"] = dict(
        flowId="flow-B-A", ordinal=1, nodeId="S1", portId="p1", fragmentIndex=1,
    )
    assert any("dropOnce" in w for w in run(project)["warnings"])
    project["links"][1]["rateKbps"] = 1
    project["flows"] = [dict(project["flows"][0], ipBytes=1500, count=12, intervalMs=1)]
    with pytest.raises(WireError) as failure:
        run(project)
    assert failure.value.code == "LIMIT"


def test_late_arp_broadcast_loss_cannot_override_request_timeout():
    project = sample("lan3.project.json")
    project["flows"] = project["flows"][:1]
    for link in project["links"]:
        link["delayMs"] = 1000
    project["actions"] = [{"tMs": 2000, "linkId": "LC", "up": False}]
    result = run(project)
    dropped, = events(result, "WIRE_DROP")
    assert (dropped["nodeId"], dropped["tMs"]) == ("C", 2252)
    terminal, = events(result, "LOST")
    assert (terminal["nodeId"], terminal["data"]["reason"]) == ("B", "arp_timeout")
    cause = result["events"][terminal["parentSeq"] - 1]
    assert cause["kind"] == "DROP" and cause["tMs"] == 1750


@pytest.mark.parametrize("delay", [-1, 0, 240])
@pytest.mark.parametrize("reason", ["disabled_line_receive", "disabled_ethernet_receive"])
def test_filtered_flood_branch_does_not_replace_the_destinations_failure(delay, reason):
    clock = SimpleNamespace(now_ms=0)
    project = dict(flows=[dict(id="f", source="A", target="B")], links=[])
    replay = Replay(clock, project, {})
    sent = replay.record("SEND", "A", "eth0", dict(flowId="f", ordinal=1), Trace("p"))
    branch = replay.record("RX", "S1", "in", {}, sent)
    copies = [(68, "B", "disabled_udp_receive"), (68 + delay, "C", reason)]
    for when, name, why in sorted(copies):
        clock.now_ms = when
        local = replay.record("RX", name, "eth0", {}, branch)
        replay.record("DROP", name, "eth0", dict(reason=why), local)
    result = replay.finish("test", [])
    packet, = result["metrics"]["packets"]
    assert packet["path"] == ["A", "S1", "B"] and packet["reason"] == "disabled_udp_receive"
    lost = result["events"][-1]
    assert lost["kind"] == "LOST" and lost["nodeId"] == "B"
    assert result["events"][lost["parentSeq"] - 1]["nodeId"] == "B"


def test_zero_traffic_and_unconnected_port_are_honest():
    project = sample("lan3.project.json")
    project["links"] = []
    result = run(project)
    assert result["metrics"]["lost"] == 2
    assert not events(result, "TX")
    assert any(e["data"]["reason"] == "unconnected_port" for e in events(result, "DROP"))
    project["flows"] = []
    project["nodes"] = project["nodes"][:1]
    project["programs"] = []
    result = run(project)
    assert result["events"] == []
    assert result["metrics"]["sent"] == 0
