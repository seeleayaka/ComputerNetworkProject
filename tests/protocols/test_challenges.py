"""Reproduce each fault independently and compare it with the unmodified input."""
from copy import deepcopy
import json

import pytest

from tests.protocols.test_studies import SCENARIOS, load, rows


def cases(key):
    spec = json.loads((SCENARIOS / "challenges" / f"{key}.challenge.json").read_bytes())
    assert (spec["format"], spec["version"]) == ("python-lab-challenge", 1)
    assert len(spec["hints"]) == 3 and all(spec["hints"])
    healthy = load(spec["studyId"])
    faulty = deepcopy(healthy)
    project = faulty["project"]
    fault = spec["fault"]
    if fault["field"] == "answerIp":
        flow, = [f for f in project["flows"] if f["id"] == fault["flowId"]]
        target = flow["traffic"]
    else:
        node, = [n for n in project["nodes"] if n["id"] == fault["nodeId"]]
        target, = [p for p in node["ports"] if p["id"] == fault["portId"]]
    assert target[fault["field"]] != fault["value"]
    target[fault["field"]] = fault["value"]
    return spec, faulty, healthy


def compare(key, values, failed_values):
    _, faulty, healthy = cases(key)
    for broken, inputs in [(True, faulty), (False, healthy)]:
        statuses = ["fail" if broken and value in failed_values else "pass" for value in values]
        for value, _, result, fields in rows(inputs, values, statuses):
            yield broken, value, result, fields


def test_negative_reply_is_not_a_lost_query():
    for broken, _, result, fields in compare("dns-reply", [None], {None}):
        assert fields["delivered"]["actual"] == fields["dnsReturned"]["actual"] == 2
        responses = {e["data"]["name"]: e["data"]["address"] for e in result["events"]
                     if e["kind"] == "DNS" and e["nodeId"] == "H1" and e["data"]["phase"] == "returned"}
        assert responses == {"lab.test": None if broken else "192.0.2.7", "absent.test": None}
        assert fields["dnsMatched"]["actual"] == (0 if broken else 1)


def test_mask_changes_arp_target_before_ttl_is_checked():
    for broken, ttl, result, fields in compare("subnet-mask", [1, 2, 64], {1, 2, 64}):
        host = [e for e in result["events"] if e["nodeId"] == "PC-A"]
        subnet = next(e["data"] for e in host if e["kind"] == "SUBNET")
        query = next(e["data"] for e in host if e["kind"] == "ARP" and e["data"]["op"] == "request")
        assert (subnet["localNet"] == subnet["targetNet"]) == broken
        assert query["targetIp"] == subnet["nextHop"] == ("192.168.20.10" if broken else "192.168.10.1")
        if broken:
            assert result["metrics"]["packets"][0]["reason"] == "arp_timeout"
            assert not any(e["kind"] == "ICMP" for e in result["events"])
        elif ttl == 1:
            assert fields["icmpReceived"]["actual"] == 1


def test_second_router_refragments_only_above_alignment_boundary():
    for broken, mtu, result, fields in compare("second-mtu", [700, 900, 907, 908, 1500], {908, 1500}):
        packet, = [p for p in result["metrics"]["packets"] if p["flowId"] == "F1" and p["ordinal"] == 13]
        splits = [e for e in result["events"] if e["traceId"] == packet["traceId"] and e["kind"] == "SPLIT"]
        assert packet["status"] == "delivered"
        assert fields["fragments"]["actual"] == sum(len(e["data"]["headersOut"]) for e in splits)
        routers = ["R2"] if mtu < 1500 else []
        if broken and mtu >= 908:
            routers.append("R3")
            second = splits[-1]["data"]
            assert (second["egress"], second["mtu"], second["headerIn"]["len"]) == ("ppp2", 900, mtu)
            assert [h["len"] for h in second["headersOut"]] == [900, 28 if mtu == 908 else 620]
            if mtu == 908:
                complete, = [e for e in result["events"] if e["traceId"] == packet["traceId"]
                             and e["nodeId"] == "H2" and e["kind"] == "REASSEMBLED"]
                assert complete["data"]["ranges"] == [[0, 880], [880, 888], [888, 1480]]
                assert fields["fragments"]["actual"] == 4
        assert [e["nodeId"] for e in splits] == routers


@pytest.mark.parametrize("key", ["dns-reply", "subnet-mask", "second-mtu"])
def test_challenge_loader_matches_one_change_and_restores_reference(key):
    challenges = pytest.importorskip("netsim.service.challenges")
    spec, faulty, healthy = cases(key)
    loaded = challenges.load(SCENARIOS, key)
    assert loaded["id"] == key
    assert all(loaded[k] == spec[k] for k in ("name", "level", "summary", "hints", "studyId"))
    assert loaded["project"] == faulty["project"] and loaded["study"] == healthy["study"]
    for inputs, repaired in [(faulty, False), (healthy, True)]:
        checked = challenges.check(SCENARIOS, key, {"project": inputs["project"]})
        assert checked["eligible"] and checked["repaired"] is repaired
        assert checked["study"] == healthy["study"]
    extra = deepcopy(healthy["project"])
    extra["links"][0]["delayMs"] += 1
    assert not challenges.check(SCENARIOS, key, {"project": extra})["eligible"]


@pytest.mark.parametrize("key", ["dns-reply", "subnet-mask"])
def test_passing_study_alone_cannot_replace_the_requested_repair(key):
    challenges = pytest.importorskip("netsim.service.challenges")
    _, _, inputs = cases(key)
    project = inputs["project"]
    if key == "dns-reply":
        next(f for f in project["flows"] if f["id"] == "lookup")["traffic"]["answerIp"] = "192.0.2.8"
    else:
        next(n for n in project["nodes"] if n["id"] == "PC-A")["ports"][0]["bits"] = 23
    values = [None] if key == "dns-reply" else [1, 2, 64]
    assert len(list(rows(inputs, values))) == len(values)
    assert not challenges.check(SCENARIOS, key, {"project": project})["repaired"]
