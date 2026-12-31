"""Shared controls, real state transitions and replay integrity."""
from copy import deepcopy

import pytest

from netsim.hardware.observe import verify_project
from netsim.service import files, planning
from netsim.wire import WireError, validate_message, validate_project
from tests.core.test_explicit import campus, network
from tests.core.test_extensions import project
from tests.core.test_lab import frame, lab, rows, run
from tests.core.test_workspace import archive, capture


def udp():
    p = network()
    for i, node in enumerate(p["nodes"][:2]):
        node["ports"][0].update(ip=f"192.0.2.{i + 1}", bits=24)
    p["flows"][0].update(count=2, intervalMs=400)
    p["lab"]["inputs"] = []
    return p


def with_commands(p, *commands):
    return dict(snapshot=files.migrate(p), planId="current", temporary=dict(controls=list(commands)))


DIRECTION = dict(kind="direction", linkId="LA", nodeId="A", portId="eth", up=False, tMs=50)
PORT = dict(kind="port", nodeId="S1", portId="p2", up=False, tMs=0)
PROTOCOL = dict(kind="protocol", nodeId="B", protocol="udp", enabled=False, tMs=200)
FLUSH = dict(kind="arpClear", nodeId="A", portId="eth", tMs=300)


def test_one_direction_blocks_only_its_real_outbound_frames():
    req = with_commands(lab(), DIRECTION, dict(DIRECTION, up=True, tMs=300))
    result = capture(req)
    r = result["payload"]
    assert [e["nodeId"] for e in rows(r, "LAB_OUTPUT")] == ["A", "B"]
    fault, = rows(r, "WIRE_DROP")
    tx = r["events"][fault["parentSeq"] - 1]
    assert (tx["nodeId"], fault["nodeId"], fault["data"]["reason"]) == ("A", "S1", "direction_down")
    assert not rows(r, "LINK")
    rows(r, "CONTROL")[0]["data"]["command"]["up"] = True
    with pytest.raises(WireError, match="定向"):
        validate_message(result)


def test_direction_uses_departure_not_queue_or_arrival_time():
    p = lab()
    p["lab"]["inputs"] = [dict(frame("one", 0, "A", "B"), count=3, intervalMs=1)]
    p["links"][0].update(rateKbps=10, delayMs=100)
    request = with_commands(p, dict(DIRECTION, tMs=25), dict(DIRECTION, tMs=80, up=True))
    r = capture(request)["payload"]
    fault, = rows(r, "WIRE_DROP")
    tx = r["events"][fault["parentSeq"] - 1]
    assert tx["tMs"] == 52 and tx["data"]["queuedMs"] == 51
    assert fault["tMs"] == 204 and len(rows(r, "LAB_OUTPUT")) == 2


def test_admin_and_physical_interruption_are_independent():
    controls = [PORT, dict(kind="link", linkId="LB", up=False, tMs=10),
                dict(PORT, up=True, tMs=100), dict(kind="link", linkId="LB", up=True, tMs=275)]
    request = with_commands(lab(), *controls)
    record = archive(request)
    p = files.open_file({"file": record})["project"]
    result = record["message"]["payload"]
    assert [(e["tMs"], e["data"]["up"]) for e in rows(result, "LINK")] == [(0, False), (275, True)]
    assert [e["tMs"] for e in rows(result, "LAB_OUTPUT")] == [304]
    assert capture(dict(snapshot=files.migrate(p), planId="current"))["payload"] == result
    rows(result, "LINK")[0]["parentSeq"] = None
    with pytest.raises(WireError):
        verify_project(p, result)


@pytest.mark.parametrize("cmd,owner", [(PROTOCOL, "B"), (dict(PROTOCOL, nodeId="A"), "A")])
def test_protocol_restart_preserves_the_original_binding(cmd, owner):
    p = udp()
    req = with_commands(p, cmd, dict(cmd, tMs=500, enabled=True))
    message = capture(req)
    r = message["payload"]
    off, = rows(r, "PROTOCOL_OFF")
    assert off["nodeId"] == owner and off["data"]["controlSeq"] == rows(r, "CONTROL")[0]["seq"]
    assert [e["traceId"] for e in rows(r, "DELIVER")] == ["packet-2"]
    assert run(p)["metrics"]["delivered"] == 2
    off["data"]["controlSeq"] = rows(r, "CONTROL")[1]["seq"]
    with pytest.raises(WireError):
        validate_message(message)


def test_suspended_bridge_and_tcp_never_emit_success():
    cmd = dict(PROTOCOL, protocol="bridge", nodeId="S1", tMs=0)
    r = capture(with_commands(lab(), cmd))["payload"]
    assert not rows(r, "LAB_OUTPUT") and not rows(r, "SWITCH") and len(rows(r, "PROTOCOL_OFF")) == 3
    p = project("tcp")
    p["lab"] = dict(layer="transport", enabled=["tcp"], inputs=[], endMs=2000)
    cmd = dict(PROTOCOL, protocol="tcp", nodeId="East", tMs=10)
    r = capture(with_commands(p, cmd))["payload"]
    assert rows(r, "PROTOCOL_OFF") and not rows(r, "DELIVER")


def test_admin_down_precedes_initial_advertisement_and_reenables_on_period():
    cmd = dict(PROTOCOL, protocol="rip", nodeId="R1", tMs=0)
    req = with_commands(campus(), cmd, dict(cmd, enabled=True, tMs=2500))
    r = capture(req)["payload"]
    tx = [e["tMs"] for e in rows(r, "RIP_TX") if e["nodeId"] == "R1"]
    assert tx and min(tx) >= 2500 and 4000 in tx
    assert any(e["nodeId"] == "R1" and e["tMs"] == 0 for e in rows(r, "PROTOCOL_OFF"))
    assert any(e["nodeId"] == "R4" and e["tMs"] == 0 for e in rows(r, "RIP_TX"))


@pytest.mark.parametrize("target,removed", [(None, True), ("192.0.2.2", True), ("192.0.2.7", False)])
def test_clear_is_explicit_targeted_and_relearns_only_from_real_traffic(target, removed):
    p = udp()
    cmd = dict(FLUSH, targetIp=target)
    message = capture(with_commands(p, cmd))
    r = message["payload"]
    flush = [e for e in rows(r, "ARP") if e["data"]["outcome"] == "manual"]
    assert len(flush) == int(removed)
    queries = [e for e in rows(r, "ARP") if e["data"]["op"] == "request" and e["nodeId"] == "A"]
    assert len(queries) == 1 + int(removed) and len(rows(r, "DELIVER")) == 2
    if removed:
        assert flush[0]["parentSeq"] == rows(r, "CONTROL")[0]["seq"]
        flush[0]["data"]["targetIp"] = "192.0.2.9"
        with pytest.raises(WireError, match="清表"):
            validate_message(message)


def test_clear_does_not_kill_pending_resolution_or_invent_empty_cache_changes():
    r = capture(with_commands(udp(), dict(FLUSH, tMs=251)))["payload"]
    assert len(rows(r, "DELIVER")) == 2 and len(rows(r, "CONTROL")) == 1
    assert not any(e["data"]["op"] == "flush" for e in rows(r, "ARP"))


def test_control_conditions_respect_match_offset_and_window():
    once = dict(event="DELIVER", nth=1)
    commands = [dict(FLUSH, tMs=25, when=once), dict(FLUSH, tMs=800, when=once),
                dict(FLUSH, tMs=0, when=dict(once, nth=3))]
    request = with_commands(udp(), *commands)
    r = capture(request)["payload"]
    delivered = rows(r, "DELIVER")[0]
    assert [e["parentSeq"] for e in rows(r, "TRIGGER")] == [delivered["seq"]] * 2
    executed, = rows(r, "CONTROL")
    assert executed["tMs"] == delivered["tMs"] + 25
    assert executed["parentSeq"] == rows(r, "TRIGGER")[0]["seq"]
    tampered = deepcopy(r)
    rows(tampered, "TRIGGER")[0]["data"]["dueMs"] += 1
    with pytest.raises(WireError):
        verify_project(planning.prepare(request)["project"], tampered)


@pytest.mark.parametrize("commands", [
    [dict(PORT, nodeId="X")], [dict(PORT, portId="oops")], [dict(DIRECTION, linkId="LB")],
    [dict(FLUSH, nodeId="S1", portId="p1")], [dict(FLUSH, tMs=1001)],
    [dict(PROTOCOL, protocol="rip")], [dict(PROTOCOL, protocol="not_a_protocol")],
    [PORT, dict(PORT, up=True)], [PROTOCOL, dict(PROTOCOL, enabled=True)],
    [dict(FLUSH, when=dict(event="reply", nth=1, flowId="notfound"))],
])
def test_invalid_controls_rejected_before_execution(commands):
    p = udp()
    p["runtime"]["controls"] = commands
    with pytest.raises(WireError) as exc:
        validate_project(p)
    assert exc.value.path.startswith("/runtime/controls/")
