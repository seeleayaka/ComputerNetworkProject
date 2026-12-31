"""F06 limits, ordering, disabled capture and indexed event matching."""
import asyncio
from copy import deepcopy

import pytest

from netsim.core.conditions import Conditions
from netsim.hardware.observe import verify_project
from netsim.service import app, files, planning
from netsim.service.observations import observe
from netsim.wire import LIMITS, WireError, validate_project
from netsim.wire.common import check_size
from netsim.wire.lab import matches
from tests.core.benchmark_backend import traffic, workloads
from tests.core.test_controls import FLUSH
from tests.core.test_lab import lab, rows, run
from tests.core.test_observations import pair


@pytest.mark.parametrize("key,count,ends", [
    ("sparse", 4, 20000), ("dense", 60, 1000), ("duplex", 60, 1000), ("wait", 1, 90000),
])
def test_paced_duplex_and_long_idle_runs_are_reproducible(key, count, ends):
    p = dict(workloads())[key]
    b = pair(p)
    result = b["message"]["payload"]
    assert result == run(p)
    assert result["metrics"]["sent"] == result["metrics"]["delivered"] == count
    events = result["events"]
    assert [e["tMs"] for e in events] == sorted(e["tMs"] for e in events)
    assert all(e["seq"] == i and (e["parentSeq"] or 0) < i for i, e in enumerate(events, 1))
    summary = observe(b)
    assert summary["cursor"]["tMs"] == ends
    assert summary["totals"]["delivered"] == count
    assert summary["counts"]["SEND"] == len(summary["evidence"]["kinds"]["SEND"])
    assert len(summary["evidence"]["kinds"]["DELIVER"]) == count
    assert all(e["kind"] == "TX" for e in (events[i - 1] for i in summary["evidence"]["kinds"]["TX"]))
    if key == "wait":
        assert rows(result, "SEND")[0]["tMs"] == 89000
        assert observe(dict(b, seq=0))["totals"]["sent"] == 0
    if key == "duplex":
        assert [e["nodeId"] for e in rows(result, "SEND")] == ["B", "A"] * 30
    request = dict(snapshot=files.migrate(p), planId="current")
    budget = planning.prepare(request)["budget"]
    assert budget["activeInputs"] == count and budget["endMs"] == ends
    assert budget["captureInputs"] and budget["captureBuiltins"]


def test_no_implicit_sampling_and_unmet_conditions_are_exactly_counted():
    scenarios = dict(workloads())
    real = pair(scenarios["dense"])["message"]["payload"]
    b = pair(scenarios["conditions"])
    other = b["message"]["payload"]
    assert real["events"] == other["events"] and real["inputDigest"] != other["inputDigest"]
    report = [a for a in observe(b)["actions"] if a["group"] == "controls"]
    assert len(report) == 500 and all(a["status"] == "notTriggered" and not a["seqs"] for a in report)
    no_inputs = pair(scenarios["no-inputs"])["message"]["payload"]
    assert no_inputs["metrics"] == real["metrics"] and len(no_inputs["events"]) < len(real["events"])
    assert "sourceDigests" not in no_inputs and real["sourceDigests"]


def test_counter_matches_naive_oracle_for_wildcards_replies_and_repeated_nth():
    selectors = [
        dict(event="RX", nth=1), dict(event="RX", nth=1, nodeId="A", portId="eth"),
        dict(event="RX", nth=1), dict(event="RX", nth=2), dict(event="RX", linkId="LA", nth=1),
        dict(event="learn", nth=1, mac="AA:BB:CC:DD:EE:FF"), dict(event="learn", nth=2),
        dict(event="reply", nth=1, flowId="wire"), dict(event="reply", nth=2, flowId="wire"),
    ]
    groups = dict(actions=[dict(when=c) for c in selectors[:2]], inputs=[dict(when=c) for c in selectors[2:]])
    counter = Conditions(groups)

    def event(kind, **data):
        return dict(kind=kind, nodeId="A", portId="eth", traceId="packet", data=data)

    source = event("SEND", flowId="wire", traffic=dict(kind="extension", protocol="http"))
    events = [source, event("RX", linkId="LA"), event("RX", linkId="LB"),
              event("SWITCH", learn=False), event("SWITCH", learn=True, srcMac="aa:bb:cc:dd:ee:ff"),
              event("EXTENSION", protocol="tcp", action="up"), event("EXTENSION", protocol="http", action="up"),
              event("SWITCH", learn=True, srcMac="aa:bb:cc:dd:ee:ff"), event("EXTENSION", protocol="http", action="up")]
    expected = [[] for _ in events]
    for group, items in groups.items():
        for index, row in enumerate(items):
            matches_at = [i for i, e in enumerate(events) if matches(row["when"], e, source)]
            expected[matches_at[row["when"]["nth"] - 1]].append((group, index))
    assert [list(counter.advance(e)) for e in events] == expected
    assert not counter


def test_conditions_are_not_accepted_just_because_the_event_is_compatible():
    p = traffic(3, 100)
    p["runtime"]["controls"] = [dict(FLUSH, tMs=0, when=dict(event="DELIVER", nth=i)) for i in (1, 2, 3)]
    r = run(p)
    assert [e["parentSeq"] for e in rows(r, "TRIGGER")] == [e["seq"] for e in rows(r, "DELIVER")]
    altered = deepcopy(p)
    altered["runtime"]["controls"][0]["when"]["nth"] = 2
    with pytest.raises(WireError, match="触发依据"):
        verify_project(altered, r)


@pytest.mark.parametrize("key", ["packets", "native", "time", "controls"])
def test_limit_has_a_correctable_location(key):
    p = traffic(60, 1)
    if key == "native":
        p = lab()
        p["lab"]["inputs"][0]["count"] = 61
    elif key == "time":
        p["lab"]["endMs"] = 90001
    elif key == "controls":
        p["runtime"]["controls"] = [FLUSH] * 513
    else:
        p["flows"][0]["count"] = 61
    with pytest.raises(WireError) as exc:
        validate_project(p)
    assert exc.value.code == "LIMIT" and exc.value.path
    assert dict(packets="60", native="60", time="90000", controls="512")[key] in exc.value.message


def test_service_checks_final_envelope_against_exact_utf8_limit(monkeypatch):
    p = traffic(1, 1)
    raw = run(p)
    key = "测" * 128
    size = check_size(dict(v=1, runId=key, type="run.completed", payload=raw), LIMITS["maxResultBytes"])

    async def received(project, *, simulator):
        return raw

    monkeypatch.setattr("netsim.runner.worker.execute", received)
    monkeypatch.setitem(LIMITS, "maxResultBytes", size)
    assert asyncio.run(app.run_project(p, key, provider=object()))["type"] == "run.completed"
    monkeypatch.setitem(LIMITS, "maxResultBytes", size - 1)
    assert asyncio.run(app.run_project(p, key, provider=object()))["payload"]["code"] == "LIMIT"
