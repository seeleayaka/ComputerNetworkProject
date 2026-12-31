"""One set of sources for PDF tables, chart references and replay navigation."""
from copy import deepcopy
import json

import pytest

from netsim.report import report
from netsim.service.reporting import report_data
from netsim.wire import WireError
from tests.core.lab_cases import cases
from tests.core.test_controls import udp
from tests.core.test_explicit import campus
from tests.core.test_lab import lab, rows
from tests.core.test_observations import pair
from tests.core.test_service import loopback
from tests.core.test_workspace import post


@pytest.mark.parametrize("key,p", list(cases()), ids=[key for key, _ in cases()])
def test_report_never_changes_the_original_or_exports_code(key, p):
    body = pair(p)
    frozen = deepcopy(body)
    data = report_data(body)
    assert body == frozen and data["scope"] == "round" and data["verifiedInput"]
    result = body["message"]["payload"]
    assert data["seq"] == len(result["events"]) and data["tMs"] == result["endMs"]
    assert data["conditions"]["capture"]["inputs"] == bool(p["settings"].get("captureInputs"))
    assert data["units"]["time"] == "ms" and data["units"]["length"] == "B"
    assert "class Program" not in json.dumps(data)
    for field in ("sent", "delivered", "lost", "unfinished", "fragments"):
        assert data["metrics"][field] == data["totals"][field]
    assert all(result["events"][item["seq"] - 1]["kind"] == "SPLIT" for item in data["splits"])
    assert all(result["events"][item["seq"] - 1]["kind"] == "REASSEMBLED" for item in data["reassembled"])
    assert all(result["events"][item["seq"] - 1]["kind"] == "LOST" for item in data["losses"])
    assert not report_data(dict(message=body["message"]))["verifiedInput"]


def test_cutoff_is_not_loss_and_the_v1_cli_preserves_its_original_contract():
    p = udp()
    p["lab"]["endMs"] = 251
    p["flows"][0]["count"] = 1
    body = pair(p)
    summary = report_data(dict(body, linkId="LA"))
    assert summary["metrics"]["lost"] == 0 and not summary["losses"]
    assert summary["metrics"]["unfinished"] == summary["windows"][0]["unfinished"] == 1
    assert summary["metrics"]["packets"][0]["status"] == "unfinished"
    original = report(body["message"])
    assert original["metrics"]["lost"] == 1 and "unfinished" not in original["metrics"]
    assert summary["counts"]["LOST"] == 1 and summary["evidence"]["unfinished"]


def test_measured_rtt_and_outcomes_are_only_available_after_real_response():
    body = pair(dict(cases())["27-echo"])
    events = body["message"]["payload"]["events"]
    delivery = rows(body["message"]["payload"], "DELIVER")[0]["seq"]
    early = report_data(dict(body, seq=delivery))
    assert early["scope"] == "prefix" and early["echoes"][0]["rttMs"] is None
    assert not early["communication"]["attempts"][0]["returnSeqs"]
    assert all(n <= delivery for n in early["echoes"][0]["events"])
    full = report_data(body)
    first, last = (events[n - 1] for n in (full["echoes"][0]["events"][0], full["echoes"][0]["events"][-1]))
    assert full["echoes"][0]["rttMs"] == last["tMs"] - first["tMs"]
    assert full["tMs"] >= full["lastEventMs"] == events[-1]["tMs"]


def test_route_and_link_selectors_use_the_validated_prefix():
    p = campus()
    p["actions"] = [dict(tMs=2000, linkId="L14", up=False), dict(tMs=3000, linkId="L14", up=True)]
    body = pair(p)
    row = next(e for e in rows(body["message"]["payload"], "ROUTE") if e["nodeId"] == "R1")
    target = dict(nodeId="R1", prefix=row["data"]["prefix"])
    data = report_data(dict(body, route=target, linkId="L14"))
    assert data["route"] == target
    assert [w["startMs"] for w in data["windows"]] == [0, 3000]
    assert data["actions"][0]["status"] == "unchanged" and data["routes"][0]["seq"] == row["seq"]
    assert len(report_data(dict(body, linkId="L14", seq=0))["windows"]) == 1
    for bad in (dict(linkId=[]), dict(route=dict(target, nodeId="gone")), dict(seq=-2)):
        with pytest.raises(WireError):
            report_data(dict(body, **bad))


def test_live_report_uses_only_supplied_snapshots_and_requires_no_execution():
    body = pair(lab())
    expected = report_data(body)
    with loopback(False):
        result = post("report", body)
        assert result == expected and result["tMs"] > result["lastEventMs"]
        assert result["communication"]["attempts"][0]["status"] == "received"
