"""Frozen evidence, cursor isolation, provenance and reproducible comparisons."""
from copy import deepcopy

import pytest

from netsim.runner.provider import local_provider
from netsim.service import files, planning
from netsim.service.comparison import compare
from netsim.service.observations import observe
from netsim.wire import WireError
from tests.core.lab_cases import cases
from tests.core.test_controls import DIRECTION, FLUSH, PORT, PROTOCOL, udp, with_commands
from tests.core.test_explicit import campus, network
from tests.core.test_lab import lab, rows, run
from tests.core.test_service import loopback, session
from tests.core.test_workspace import archive, example, post, run_live


def pair(p):
    return dict(project=p, message=dict(v=1, type="run.completed", runId="inspect", payload=run(p)))


def view(record):
    return dict(project=planning.prepare(record["request"])["project"], message=record["message"])


def test_switch_state_and_same_millisecond_have_no_lookahead():
    body = pair(lab())
    old = deepcopy(body)
    event = rows(body["message"]["payload"], "SWITCH")[0]
    seq = event["seq"]
    later = observe(dict(body, nodeId="S1"))
    first = observe(dict(body, seq=seq, nodeId="S1"))
    previous = observe(dict(body, seq=seq - 1, nodeId="S1"))
    assert first["cursor"]["tMs"] == previous["cursor"]["tMs"]
    assert [len(x["state"]["nodes"]["S1"]["fdb"]) for x in (later, previous, first)] == [2, 0, 1]
    assert first["counts"]["SWITCH"] == 1 and not previous["counts"].get("SWITCH")
    assert first["evidence"]["kinds"]["SWITCH"] == [seq]
    assert all(e["seq"] <= seq for e in first["readings"])
    assert first["state"] == observe(dict(body, seq=seq, nodeId="A"))["state"]
    initial = observe(dict(body, seq=0))
    assert not initial["readings"] and initial["state"] == body["message"]["payload"]["initial"]
    assert observe(dict(body, seq=seq, nodeId="S1")) == first and body == old


def test_filters_and_paging_only_affect_selected_measurements():
    body = pair(udp())
    filtered = dict(body, traceId="packet-2")
    all_rows = observe(filtered)
    first = observe(dict(filtered, limit=3))
    assert first["evidence"] == all_rows["evidence"]
    assert list(first["evidence"]["traces"]) == ["packet-2"]
    assert first["counts"]["DELIVER"] == 1 and first["counts"]["LOST"] == 0
    assert first["page"]["nextOffset"] == 3
    rest = observe(dict(filtered, offset=3))
    assert first["readings"] + rest["readings"] == all_rows["readings"]
    assert any(e["key"] == "TX.queuedMs" and e["value"] == 0 and e["unit"] == "ms" for e in rest["readings"])
    empty = observe(dict(body, seq=1, traceId="packet-2"))
    assert not empty["readings"] and not empty["evidence"]["traces"]
    assert empty["actions"][0]["seqs"] == [1]


def test_no_sample_not_collected_measured_zero_and_version_are_distinct():
    p = dict(cases())["19-temperature"]
    p["flows"][0]["traffic"]["values"]["temp"] = 0
    body = pair(p)
    before = observe(dict(body, nodeId="West", seq=0))
    assert before["signals"][0]["status"] == "noSamples"
    actual = observe(dict(body, nodeId="West"))
    signal = actual["signals"][0]
    assert signal["status"] == "measured" and signal["samples"] == 1
    sample, = [e for e in actual["readings"] if e["key"] == signal["key"]]
    assert sample["value"] == 0 and sample["unit"] == "°C" and sample["source"] == "program"
    assert sample["programId"] == signal["programId"] == "temperature-v1"
    assert set(sample["meters"]) <= planning.catalog()["meters"].keys()
    assert sample["seq"] in actual["evidence"]["kinds"]["EXTENSION"]
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    missing = observe(dict(pair(p), nodeId="West"))
    assert missing["signals"][0]["status"] == "notCollected" and missing["signals"][0]["samples"] is None
    assert not any(r["source"] == "program" for r in missing["readings"])
    p["nodes"][1]["extensionRoles"] = {"temperature": {"send": None, "receive": None}}
    assert observe(dict(pair(p), nodeId="West"))["signals"][0]["status"] == "notParticipating"


def test_rip_readings_are_captured_separately_and_do_not_predict_decisions():
    p = campus()
    body = pair(p)
    first = rows(body["message"]["payload"], "RIP_RX")[0]
    actual = observe(dict(body, nodeId=first["nodeId"], seq=first["seq"]))
    by_key = {r["key"]: r for r in actual["readings"] if r["seq"] == first["seq"]}
    assert by_key["RIP_RX.advertised"]["value"] == 1
    assert by_key["RIP_RX.candidate"]["value"] == 2
    assert by_key["RIP_RX.decisionMetric"]["source"] == "program"
    assert by_key["RIP_RX.decisionMetric"]["entry"] == 0
    assert not any(row["prefix"] == by_key["RIP_RX.candidate"]["prefix"]
                   for row in actual["state"]["nodes"][first["nodeId"]]["routes"])
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    no_calls = observe(pair(p))
    assert not any(e["key"] == "RIP_RX.decisionMetric" for e in no_calls["readings"])
    assert any(e["key"] == "RIP_RX.advertised" for e in no_calls["readings"])


def test_conditions_include_pending_outside_window_and_actual_effects():
    match = dict(event="DELIVER", nth=1)
    req = with_commands(udp(), dict(FLUSH, tMs=19, when=match), dict(FLUSH, tMs=800, when=match),
                        dict(PROTOCOL, when=dict(match, nth=5)))
    data = view(archive(req))
    result = data["message"]["payload"]
    at_zero = observe(dict(data, seq=0))["actions"]
    assert all(row["status"] == "waiting" and row["dueMs"] is None for row in at_zero[1:])
    trigger = rows(result, "TRIGGER")[0]
    matched = observe(dict(data, seq=trigger["seq"]))["actions"][1]
    assert matched["status"] == "matched" and matched["causeSeq"] == trigger["parentSeq"]
    final = observe(data)["actions"]
    assert [row["status"] for row in final] == ["applied", "applied", "outsideWindow", "notTriggered"]
    assert final[1]["dueMs"] == trigger["tMs"] + 19
    assert result["events"][final[1]["effects"][0] - 1]["data"]["outcome"] == "manual"


def test_link_applied_versus_unchanged_direction_failures_and_blocked_packets():
    req = with_commands(lab(), PORT, DIRECTION, dict(kind="link", linkId="LC", up=True, tMs=0))
    body = view(archive(req))
    actual = observe(body)
    link, port, direction = actual["actions"][-3:]
    assert link["status"] == "unchanged" and not link["seqs"]
    assert port["effects"] == actual["evidence"]["kinds"]["LINK"]
    assert direction["effects"] and all(body["message"]["payload"]["events"][i - 1]["data"]["reason"]
                                        == "direction_down" for i in direction["effects"])
    blocked = observe(pair(network()))
    assert blocked["actions"][-1]["status"] == "blocked" and blocked["totals"]["blocked"] == 1
    assert blocked["totals"]["sent"] == blocked["totals"]["lost"] == 0


def test_last_event_before_a_quiet_tail_never_labels_a_condition_as_missed():
    cmd = dict(PROTOCOL, when=dict(event="DELIVER", nth=3))
    body = view(archive(with_commands(udp(), cmd)))
    last = len(body["message"]["payload"]["events"])
    early = observe(dict(body, seq=last))
    full = observe(body)
    assert early["cursor"]["tMs"] < full["cursor"]["tMs"]
    assert early["actions"][-1]["status"] == "waiting" and not early["cursor"]["complete"]
    assert full["actions"][-1]["status"] == "notTriggered" and full["cursor"]["complete"]


def test_active_stops_follow_actual_events_without_changing_bindings_or_filtering_state():
    stop = dict(PROTOCOL, nodeId="S1", protocol="bridge", tMs=15)
    restart = dict(stop, enabled=True, tMs=156)
    commands = [PORT, stop, DIRECTION, restart, dict(PORT, up=True, tMs=200), dict(DIRECTION, up=True, tMs=202)]
    body = view(archive(with_commands(lab(), *commands)))
    controls = rows(body["message"]["payload"], "CONTROL")
    early = observe(dict(body, seq=controls[2]["seq"], nodeId="C"))
    assert [s["command"] for s in early["activeControls"]] == [PORT, stop, DIRECTION]
    assert early["activeControls"][1]["seq"] == controls[1]["seq"]
    standalone = observe(dict(message=body["message"], seq=controls[3]["seq"]))
    assert [s["command"] for s in standalone["activeControls"]] == [PORT, DIRECTION]
    assert not observe(body)["activeControls"]
    assert not observe(dict(body, seq=0))["activeControls"]


@pytest.mark.parametrize("case,fault", [("31-ipv4-loss", "fragment"), ("33-tcp-retry", "tcp"),
                                       ("34-tcp-retry", "tcp"), ("35-tcp-retry", "tcp")])
def test_trace_fault_to_real_frame_or_transparent_service(case, fault):
    p = dict(cases())[case]
    body = pair(p)
    final = observe(body)
    selected = final["actions"][-1]
    assert selected["kind"] == fault and selected["status"] == "applied"
    seq, = selected["seqs"]
    origin = body["message"]["payload"]["events"][seq - 1]
    assert origin["kind"] in ("WIRE_DROP", "HANDOFF")
    assert any(seq in row["seqs"] for row in final["evidence"]["reasons"])
    assert observe(dict(body, seq=seq - 1))["actions"][-1]["status"] == "waiting"
    assert final["totals"]["delivered"] == int(fault == "tcp")


def test_missed_selector_and_cutoff_are_not_confirmed_loss():
    p = dict(cases())["31-ipv4-loss"]
    p["settings"]["dropOnce"]["fragmentIndex"] = 20
    missed = observe(pair(p))
    assert missed["actions"][-1]["status"] == "notTriggered" and missed["totals"]["delivered"] == 1
    p = udp()
    p["lab"]["endMs"] = 251
    p["flows"][0]["count"] = 1
    data = observe(pair(p))
    assert data["counts"]["LOST"] == 1 and data["totals"]["unfinished"] == 1 and data["totals"]["lost"] == 0


@pytest.mark.parametrize("bad", [dict(seq=-1), dict(seq=100000), dict(seq=True), dict(nodeId="none"),
                                  dict(traceId=[]), dict(limit=0), dict(limit=2001), dict(offset=-1)])
def test_no_implicit_coercion_or_invalid_target(bad):
    with pytest.raises(WireError):
        observe(dict(pair(lab()), **bad))


def test_compare_one_or_more_parameters_and_ignore_layout():
    req = with_commands(dict(cases())["38-burst"])
    left = archive(req)
    right = dict(req, variation=dict(variable="port.R1.lan20.mtu", value=1500))
    right = deepcopy(right)
    right["snapshot"]["project"]["nodes"].reverse()
    right["snapshot"]["project"]["nodes"][0]["x"] += 10
    right["snapshot"]["project"]["links"].reverse()
    one = compare(dict(left=left, right=archive(right)))
    assert one["singleVariable"] and one["variable"]["id"] == "port.R1.lan20.mtu"
    assert one["differences"][0]["path"] == "/nodes/R1/ports/lan20/mtu"
    assert one["left"]["totals"]["fragments"] == 12 and one["right"]["totals"]["fragments"] == 0
    right["snapshot"]["project"]["links"][0]["delayMs"] += 1
    two = compare(dict(left=left, right=archive(right)))
    assert not two["singleVariable"] and len(two["differences"]) == 2 and not two["canSkipPrefix"]


def test_replay_prefix_requires_same_configuration_and_exact_original_jobs():
    p = lab()
    jobs = p["lab"]["inputs"]
    snap = files.migrate(p)
    left = archive(dict(snapshot=snap, temporary=dict(inputs=jobs[:1])))
    right = archive(dict(snapshot=snap, planId="current"))
    comp = compare(dict(left=left, right=right))
    assert comp["canSkipPrefix"] and comp["commonPrefix"] == len(left["message"]["payload"]["events"])
    snap["project"]["programs"][0]["source"] += "\n"
    changed = compare(dict(left=left, right=archive(dict(snapshot=snap, planId="current"))))
    assert not changed["canSkipPrefix"] and not changed["singleVariable"]
    source = next(d for d in changed["differences"] if d["path"].endswith("/source"))
    assert len(source["left"]["sha256"]) == 64 and source["left"] != source["right"]


def test_unknown_or_edited_inputs_cannot_support_causal_attribution():
    req = example()
    left = archive(req)
    right = archive(dict(req, variation=dict(variable="link.L.delayMs", value=88)))
    p = planning.prepare(req)["project"]
    msg = deepcopy(left["message"])
    msg["payload"].pop("inputDigest")
    old = dict(format="python-lab-replay", version=1, project=p, message=msg)
    for source in (old, msg):
        compared = compare(dict(left=source, right=right))
        assert not compared["verifiedInputs"] and not compared["singleVariable"] and not compared["canSkipPrefix"]
    assert not observe(dict(message=msg))["verifiedInput"]
    right["message"]["payload"]["inputDigest"] = "0" * 64
    with pytest.raises(WireError):
        compare(dict(left=left, right=right))


def test_live_cursor_and_comparison_are_read_only():
    with loopback(True, local_provider()), session() as ws:
        saved = []
        for i in (12, 24):
            request = dict(example(), variation=dict(variable="link.L.delayMs", value=i))
            project = post("prepare", request)["project"]
            message = run_live(ws, f"obs{i}", project)
            partial = post("observe", dict(project=project, message=message, seq=1))
            assert partial["cursor"]["seq"] == 1 and not partial["readings"]
            saved.append(post("files/record", dict(request=request, message=message, name=str(i))))
        data = post("compare", dict(left=saved[0], right=saved[1]))
        assert data["singleVariable"] and data["right"]["cursor"]["runId"] == "obs24"
        assert data["left"]["totals"]["nativeOutputs"] == 1


@pytest.mark.parametrize("case,p", list(cases()), ids=[key for key, _ in cases()])
def test_all_original_lab_cases_reconcile_evidence_and_aggregate_counts(case, p):
    body = pair(p)
    events = body["message"]["payload"]["events"]
    report = observe(body)
    assert sum(report["counts"].values()) == len(events)
    assert sorted(s for group in report["evidence"]["traces"].values() for s in group) == list(range(1, len(events) + 1))
    for kind, seqs in report["evidence"]["kinds"].items():
        assert report["counts"][kind] == len(seqs)
        assert all(events[i - 1]["kind"] == kind for i in seqs)
    metrics = body["message"]["payload"]["metrics"]
    for field in ("delivered", "sent", "fragments"):
        assert report["totals"][field] == metrics[field]
