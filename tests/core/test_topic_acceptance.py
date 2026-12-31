"""Outcome checks for P1–P4. Corroborate receipts, not just sent/delivered totals."""
from copy import deepcopy
from functools import lru_cache
from ipaddress import IPv4Address

import pytest

from netsim.hardware.observe import verify_project
from netsim.wire import WireError, validate_message, validate_project
from netsim.wire.packets import checksum
from tests.core.lab_cases import cases
from tests.core.test_lab import rows, run


@lru_cache
def _catalog():
    return {int(name[:2]): p for name, p in cases()}


def case(number):
    return deepcopy(_catalog()[number])


def verify(p, r):
    validate_message(dict(v=1, type="run.completed", runId="verify", payload=r))
    verify_project(p, r)


@pytest.mark.parametrize("number", [1, 3, 4, 5, 26, 28, 32])
@pytest.mark.parametrize("record", [True, False])
def test_native_rx_cannot_lose_or_change_its_receipt(number, record):
    p = case(number)
    p["settings"].update(captureInputs=record, captureBuiltins=record)
    r = run(p)
    e = rows(r, "LAB_OUTPUT")[-1]
    for key, false in [("payload", "cc"), ("src", "02:ab:cd:ef:12:34")]:
        edited = deepcopy(r)
        edited["events"][e["seq"] - 1]["data"][key] = false
        with pytest.raises(WireError):
            verify(p, edited)
    if number != 32:
        assert r["events"].pop() == e
        with pytest.raises(WireError, match="处理结果"):
            verify(p, r)


@pytest.mark.parametrize("number", [30, 31])
def test_same_fragment_rule_on_transparent_and_real_link(number):
    p = case(number)
    r = run(p)
    assert r["metrics"]["lost"] == 1 and r["metrics"]["fragments"] == 3 and not r["warnings"]
    drops = [e for e in r["events"] if e["kind"] in ("HANDOFF", "WIRE_DROP") and e["data"].get("reason") == "injected"]
    assert len(drops) == 1 and drops[0]["kind"] == ("HANDOFF" if number == 30 else "WIRE_DROP")
    assert rows(r, "DROP")[-1]["data"]["reason"] == "reassembly_timeout"
    p["settings"]["dropOnce"]["fragmentIndex"] = 1
    with pytest.raises(WireError, match="dropOnce"):
        verify_project(p, r)
    del p["settings"]["dropOnce"]
    assert run(p)["metrics"]["delivered"] == 1


@pytest.mark.parametrize("number", [17, 21])
def test_tcp_fault_needs_an_active_service(number):
    p = case(number)
    p["flows"][0]["traffic"]["fault"] = "first_data"
    with pytest.raises(WireError, match="TCP"):
        validate_project(p)


def test_vlan_requires_port_configuration_only_as_a_goal():
    p = case(29)
    for n in p["nodes"]:
        n.pop("vlan", None)
    with pytest.raises(WireError, match="VLAN"):
        validate_project(p)
    p["lab"]["goal"] = "bridge"
    assert rows(run(p), "LAB_OUTPUT")


def test_length_counts_unpadded_data():
    p = case(32)
    delivered, = rows(run(p), "LAB_OUTPUT")
    assert delivered["data"]["etherType"] == 9
    assert delivered["data"]["payload"] == "aaaa0300000088b5ff" + "00" * 37
    p["lab"]["inputs"][0]["body"]["etherType"] = 37
    with pytest.raises(WireError, match="802.3"):
        validate_project(p)


@pytest.mark.parametrize("number", [33, 34, 35])
def test_tcp_odd_data_retry_and_release_are_observed(number):
    p = case(number)
    r = run(p)
    calls = [e for e in rows(r, "EXTENSION") if e["data"]["protocol"] == "tcp"]
    segments = [e for e in calls if e["data"]["action"] == "down"]
    flags = [e["data"]["outputs"]["values"]["flags"] for e in segments]
    assert flags[:3] == ["SYN", "SYN ACK", "ACK"]
    assert flags[-4:] == ["FIN ACK", "ACK", "FIN ACK", "ACK"]
    assert sum(e["data"]["outputs"]["values"].get("state") == "CLOSED" for e in calls) == 2
    first, retry = [e["data"]["outputs"] for e in segments if e["data"]["outputs"]["values"]["size"]]
    assert retry["hex"] == first["hex"] and retry["values"]["retry"] == 1
    assert [e["data"]["outputs"]["hex"] for e in calls if e["data"]["action"] == "up"] == ["616263"]
    src, dst = [IPv4Address(rows(r, "SEND")[0]["data"][k]).packed for k in ("src", "dst")]
    for e in segments:
        segment = bytes.fromhex(e["data"]["outputs"]["hex"])
        assert checksum(src + dst + b"\x00\x06" + len(segment).to_bytes(2) + segment) == 0
    fault = next(e for e in r["events"] if e["kind"] in ("WIRE_DROP", "HANDOFF") and e["data"].get("reason"))
    changed = "tcp_first_ack" if number != 34 else "tcp_first_data"
    fault["data"]["reason"] = changed
    for e in rows(r, "DROP"):
        if e["parentSeq"] == fault["seq"]:
            e["data"]["reason"] = changed
    with pytest.raises(WireError, match="TCP"):
        verify_project(p, r)


def test_response_triggers_follow_the_top_service_only():
    p = case(36)
    r = run(p)
    assert [e["data"]["flowId"] for e in rows(r, "SEND")] == ["lookup", "page", "image"]
    first, second = [r["events"][t["parentSeq"] - 1] for t in rows(r, "TRIGGER")]
    assert first["kind"] == "DNS" and first["data"]["phase"] == "returned"
    assert second["data"]["protocol"] == "http" and second["data"]["action"] == "up"
    responses = [bytes.fromhex(e["data"]["outputs"]["hex"]) for e in rows(r, "EXTENSION")
                 if e["data"]["note"] == "收到响应"]
    assert len(responses) == 2 and b"/topology.svg" in responses[0] and responses[1].startswith(b"<svg")
    for response in [e for e in rows(r, "EXTENSION") if e["data"]["note"] == "收到响应"]:
        # A TCP ACK emitted during on_receive is a sibling of delivery, never its cause.
        seen = []
        while response["kind"] != "RX":
            d = response["data"]
            assert d["role"] == "receive"
            if not seen or d["protocol"] != seen[-1]:
                seen.append(d["protocol"])
            response = r["events"][response["parentSeq"] - 1]
        assert seen == ["http", "tcp", "ipv4", "ethernet", "line"]
    p["flows"][1]["when"]["nth"] = 2
    assert run(p)["metrics"]["sent"] == 1
    p["flows"][1]["when"]["flowId"] = "page"
    with pytest.raises(WireError, match="响应"):
        validate_project(p)


def test_mail_is_read_from_the_same_simulation():
    r = run(case(37))
    received = [a["data"]["outputs"]["values"]["content"] for a in rows(r, "EXTENSION")
                if a["data"]["note"] in ("邮件已入箱", "客户端收到邮件")]
    assert received == ["模拟收发实验"] * 2


def test_burst_reassembles_after_measured_queue_delay():
    r = run(case(38))
    assert r["metrics"]["delivered"] == 4 and r["metrics"]["fragments"] == 12
    assert max(e["data"]["queuedMs"] for e in rows(r, "TX")) > 0
    assert len(rows(r, "REASSEMBLED")) == 4
