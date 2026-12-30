"""Check the importable study inputs against real packets and raw event evidence."""
from copy import deepcopy
import json
from pathlib import Path

import pytest

study = pytest.importorskip("netsim.study")

from netsim.wire import WireError
from tests.protocols.test_runner import run

SCENARIOS = Path(__file__).resolve().parents[2] / "scenarios"


def load(name):
    return {
        "project": json.loads((SCENARIOS / f"{name}.project.json").read_bytes()),
        "study": json.loads((SCENARIOS / "studies" / f"{name}.study.json").read_bytes()),
    }


def rows(inputs, values, status="pass"):
    original = deepcopy(inputs)
    planned = study.plan(inputs)["rows"]
    assert [row["value"] for row in planned] == values
    for index, row in enumerate(planned):
        assert row["index"] == index
        result = run(row["project"])
        message = dict(v=1, type="run.completed", runId=f"study-{index}", payload=result)
        review = study.evaluate(dict(inputs, index=index, message=message))
        expected = status[index] if isinstance(status, list) else status
        assert (review["value"], review["status"]) == (row["value"], expected), review
        fields = {r["metric"]: r for r in review["results"]}
        assert list(fields) == [rule["metric"] for rule in inputs["study"]["rules"]]
        for field in fields.values():
            if field["seq"] is not None:
                evidence = result["events"][field["seq"] - 1]
                assert evidence["tMs"] == field["tMs"]
        yield row["value"], row["project"], result, fields
    assert inputs == original


def test_campus_mtu_alignment_and_one_delivery():
    inputs = load("campus-mtu")
    for mtu, project, result, fields in rows(inputs, [700, 900, 907, 908, 1500]):
        expected = deepcopy(inputs["project"])
        router = next(n for n in expected["nodes"] if n["id"] == "R2")
        next(p for p in router["ports"] if p["id"] == "ppp2")["mtu"] = mtu
        assert project == expected

        packet, = [p for p in result["metrics"]["packets"]
                   if p["flowId"] == "F1" and p["ordinal"] == 13]
        events = [e for e in result["events"] if e["traceId"] == packet["traceId"]]
        assert [e["nodeId"] for e in events if e["kind"] == "DELIVER"] == ["H2"]
        hop, = [e for e in events if e["kind"] in ("SPLIT", "FORWARD") and e["nodeId"] == "R2"]
        assert hop["data"]["egress"] == "ppp2"
        assert fields["firstLength"]["seq"] == hop["seq"]
        assert fields["meanDelayMs"]["actual"] == packet["doneMs"] - packet["sentMs"]

        # The non-final fragment payload is rounded down to a multiple of 8.
        width = (mtu - 20) // 8 * 8
        headers = hop["data"]["headersOut"]
        assert [(h["offset"], h["len"], h["mf"]) for h in headers] == [
            (start // 8, 20 + min(width, 1480 - start), start + width < 1480)
            for start in range(0, 1480, width)
        ]
        assert fields["firstLength"]["actual"] == headers[0]["len"]
        offset = fields["secondOffset"]
        if mtu == 1500:
            assert hop["kind"] == "FORWARD"
            assert offset["status"] == "missing" and offset["actual"] is None
        else:
            assert offset["actual"] == width // 8 and offset["seq"] == hop["seq"]
            complete, = [e for e in events if e["kind"] == "REASSEMBLED"]
            assert complete["data"]["ranges"] == [
                [i, min(i + width, 1480)] for i in range(0, 1480, width)
            ]


@pytest.mark.parametrize("case", ["normal", "negative", "missing"])
def test_dns_query_delivery_does_not_guarantee_a_positive_reply(case):
    inputs = load("roles-dns")
    if case == "negative":
        inputs["project"]["flows"][0]["traffic"]["answerIp"] = None
    if case == "missing":
        inputs["project"]["settings"]["dropOnce"] = dict(
            flowId="lookup", ordinal=1, nodeId="R2", portId="wan", fragmentIndex=2)
    (_, _, result, fields), = rows(inputs, [None], "pass" if case == "normal" else "fail")
    replies = [e for e in result["events"] if e["kind"] == "DNS" and e["data"]["phase"] == "returned"]
    assert result["metrics"]["delivered"] == fields["delivered"]["actual"] == 2
    assert fields["delivered"]["status"] == "pass"
    assert fields["dnsReturned"]["actual"] == len(replies) == (1 if case == "missing" else 2)
    assert fields["dnsAnswered"]["actual"] == sum(e["data"]["address"] is not None for e in replies)
    assert fields["dnsNegative"]["actual"] == 1  # only the absent flow
    assert fields["dnsMatched"]["status"] == ("pass" if case == "normal" else "fail")


def test_no_traffic_does_not_hide_rip_or_create_a_delivery_rate():
    inputs = load("roles-rip")
    for period, _, result, fields in rows(inputs, [1000, 2000]):
        assert result["endMs"] == 2500
        assert not result["metrics"]["packets"]
        assert fields["deliveryRate"]["status"] == "missing"
        assert fields["deliveryRate"]["actual"] is None
        r1 = [e for e in result["events"] if e["nodeId"] == "R1"]
        tx = [e["tMs"] for e in r1 if e["kind"] == "RIP_TX"]
        assert tx == [0, 52, *range(period, 2501, period)]
        assert fields["ripTx"]["actual"] == 2 * len(tx)
        assert fields["routeChanges"]["actual"] == sum(e["kind"] == "ROUTE" for e in r1)
        # Both rows have identical ports, zero traffic and the same end time.
        # A replay for the other period must be rejected before grading it.
        if period == 1000 and "inputDigest" in result:
            message = dict(v=1, type="run.completed", runId="study-0", payload=result)
            with pytest.raises(WireError) as error:
                study.evaluate(dict(inputs, index=1, message=message))
            assert error.value.path == "/message/payload/inputDigest"


def test_direct_ttl_only_counts_icmp_received_at_source():
    for ttl, _, result, fields in rows(load("direct"), [1, 2, 64]):
        icmp = [(e["nodeId"], e["data"]["phase"], e["data"]["type"], e["data"]["code"])
                for e in result["events"] if e["kind"] == "ICMP"]
        if ttl == 1:
            assert icmp == [("R1", "generated", 11, 0), ("PC-A", "received", 11, 0)]
            assert fields["icmpReceived"]["actual"] == 1
            assert fields["meanDelayMs"]["status"] == "missing"
        else:
            assert not icmp
            hop, = [e for e in result["events"] if e["kind"] == "FORWARD"]
            assert hop["data"]["headersOut"][0]["ttl"] == ttl - 1
