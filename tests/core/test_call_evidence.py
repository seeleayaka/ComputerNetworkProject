"""Bring the exact version and captured input into a new local test."""
from copy import deepcopy
import json

import pytest

from netsim.runner.chain import chain
from netsim.runner.extensions import trial
from netsim.runner.provider import local_provider
from netsim.service.calls import calls
from netsim.wire import WireError, validate_message
from tests.core.lab_cases import cases
from tests.core.test_explicit import campus
from tests.core.test_lab import lab, rows
from tests.core.test_observations import pair
from tests.core.test_service import loopback, read, session
from tests.core.test_workspace import post, run_live


def project(name):
    p = dict(cases())[name]
    p["runtime"] = dict(addressing="explicit")
    p["settings"]["captureInputs"] = True
    return p


def selected(body, protocol, role=None):
    row = next(r for r in calls(body)["calls"] if r["protocol"] == protocol and (not role or r["role"] == role))
    return calls(dict(body, seq=row["seq"], entry=row["entry"]))


def envelope(info):
    return dict(v=1, type=info["trialType"], runId="try", payload=dict(info["payload"], trusted=True))


@pytest.mark.parametrize("source,protocol", [(lab, "bridge"), (campus, "rip")])
def test_one_real_case_is_a_topology_free_chain(source, protocol):
    p = source()
    p["settings"]["captureInputs"] = True
    b = pair(p)
    original = deepcopy(b)
    data = selected(b, protocol, "receive" if protocol == "rip" else "forward")
    origin = data["origin"]
    step = data["payload"]["experiment"]["steps"][0]
    assert data["trialType"] == "protocol.chain" and "trusted" not in data["payload"]
    assert step["instance"] == origin["nodeId"] and step["case"]["inputs"] == data["inputs"]
    assert origin["sourceDigest"] == b["message"]["payload"]["sourceDigests"][origin["programId"]]
    assert origin["runId"] == "inspect" and origin["eventSeq"] == [origin["seq"]]
    assert validate_message(envelope(data))
    result = chain(data["payload"])["steps"][0]
    assert result["result"] == data["outputs"] and result["differences"] == []
    if protocol == "rip":
        assert origin["entry"] == 0
        with pytest.raises(WireError):
            calls(dict(b, seq=origin["seq"]))
    assert b == original


def test_readonly_when_builtin_missing_inputs_or_lacking_callback_context():
    builtin = selected(pair(lab()), "ethernet")
    assert builtin["origin"]["reason"] == "builtin" and builtin["inputs"] and not builtin["payload"]
    p = lab()
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    data = selected(pair(p), "bridge")
    assert data["origin"]["reason"] == "not_captured"
    assert data["inputs"] is None and data["payload"] is None
    old = project("19-temperature")
    del old["runtime"]
    saved = selected(pair(old), "temperature")
    assert saved["origin"]["reason"] == "missing_context"
    assert saved["inputs"] and saved["outputs"] and not saved["payload"]


def test_group_nested_actions_and_validate_exact_timer_ancestry():
    body = pair(project("34-tcp-retry"))
    original = deepcopy(body)
    data = selected(body, "tcp")
    first, second = data["origin"]["eventSeq"]
    assert second > first + 1
    assert data == calls(dict(body, seq=second))
    assert [e["action"] for e in data["outputs"]] == ["down", "wait"]
    assert [s["data"]["outputs"] for s in trial(data["payload"])["steps"]] == [
        e["outputs"] for e in data["outputs"]]
    page = calls(dict(body, offset=1, limit=2))
    assert page["total"] > 2 and page["calls"] == calls(body)["calls"][1:3]
    timer = next(e for e in rows(body["message"]["payload"], "EXTENSION")
                 if e["data"]["callback"] == "on_timer")
    check = calls(dict(body, seq=timer["seq"]))
    assert check["inputs"]["timerKey"] and validate_message(envelope(check))
    assert body == original
    timer["data"]["invocation"]["timerKey"] = "other"
    with pytest.raises(WireError, match="等待动作"):
        calls(body)


@pytest.mark.parametrize("key", ["count", "callSeq", "values", "peer_ip", "now_ms", "upper", "missing"])
def test_reject_modified_context_or_regrouping(key):
    body = pair(project("34-tcp-retry"))
    seq, another = selected(body, "tcp")["origin"]["eventSeq"]
    events = body["message"]["payload"]["events"]
    data = events[seq - 1]["data"]
    if key == "count":
        data["invocation"]["count"] += 1
    elif key == "callSeq":
        events[another - 1]["data"]["callSeq"] = another
    elif key == "values":
        events[another - 1]["data"]["inputs"]["values"]["text"] = "other"
    elif key == "missing":
        data.pop("invocation")
        data.pop("callSeq")
    else:
        data["invocation"]["meta"][key] = dict(peer_ip="10.1.1.9", now_ms=99, upper="http")[key]
    with pytest.raises(WireError):
        calls(body)


def test_vlan_port_is_actual_and_checked():
    body = pair(project("28-vlan-10"))
    data = selected(body, "vlan")
    assert data["inputs"]["meta"]["vlans"] == [10]
    assert trial(data["payload"])["steps"][0]["data"]["observations"] == data["observations"]
    rows(body["message"]["payload"], "EXTENSION")[0]["data"]["invocation"]["meta"]["vlans"] = [20]
    with pytest.raises(WireError, match="VLAN"):
        calls(body)


@pytest.mark.parametrize("name", [name for name, p in cases() if p.get("extensions")])
def test_each_explicit_extension_event_has_one_origin(name):
    body = pair(project(name))
    actual = rows(body["message"]["payload"], "EXTENSION")
    keys = {e["data"]["protocol"] for e in actual}
    groups = [r for r in calls(dict(body, limit=2000))["calls"] if r["protocol"] in keys]
    assert actual and all(not g["reason"] for g in groups)
    assert sorted(seq for g in groups for seq in g["eventSeq"]) == [e["seq"] for e in actual]
    assert all(len(g["eventSeq"]) == body["message"]["payload"]["events"][g["seq"] - 1]
               ["data"]["invocation"]["count"] for g in groups)


def duplex(body):
    events = rows(body["message"]["payload"], "EXTENSION")
    send, receive = [calls(dict(body, seq=e["seq"])) for e in events]
    step = receive["payload"]["calls"][0]
    step.update(take=dict(step=0, command=0), hex="")
    send["payload"]["calls"].append(step)
    return send, receive


def test_duplex_bytes_references_and_rejected_context():
    data, received = duplex(pair(project("19-temperature")))
    request = envelope(data)
    frames = trial(request["payload"])["steps"]
    assert [s["inputIndex"] for s in frames] == [0, 1]
    assert frames[0]["data"]["outputs"]["hex"] == frames[1]["data"]["inputs"]["hex"]
    assert frames[1]["data"]["outputs"] == received["outputs"][0]["outputs"]
    assert validate_message(request)
    assert validate_message(dict(v=1, type="extension.completed", runId="ok", payload=dict(steps=frames)))
    step = request["payload"]["calls"][-1]
    for change in (dict(take=dict(step=1, command=0)), dict(hex="01"), dict(timerKey="test"),
                   dict(callback="on_send"), dict(programId="wrong"), dict(values=dict(unknown=1))):
        invalid = deepcopy(request)
        invalid["payload"]["calls"][-1].update(change)
        with pytest.raises(WireError):
            validate_message(invalid)
    step["take"]["command"] = 15
    with pytest.raises(WireError, match="没有报文"):
        trial(request["payload"])


def test_live_extraction_requires_new_consent_and_can_pass_actual_bytes():
    p = project("19-temperature")
    with loopback(True, local_provider()), session() as ws:
        b = dict(project=p, message=run_live(ws, "origin", p))
        info, receive = duplex(b)
        source = post("calls", dict(b, seq=info["origin"]["seq"]))
        assert source["origin"] == info["origin"] and "trusted" not in source["payload"]
        ws.send(json.dumps(dict(v=1, runId="no", type=source["trialType"], payload=source["payload"])))
        assert read(ws)["payload"]["code"] == "UNTRUSTED"
        invalid = deepcopy(envelope(info))
        invalid["runId"] = "invalid"
        invalid["payload"]["calls"][1]["take"]["step"] = 1
        ws.send(json.dumps(invalid))
        assert read(ws)["payload"]["path"] == "/calls/1/take"
        ws.send(json.dumps(envelope(info)))
        assert read(ws)["type"] == "run.accepted"
        result = read(ws, 20)
        assert result["type"] == "extension.completed", result
        steps = result["payload"]["steps"]
        assert len(steps) == 2 and steps[1]["data"]["outputs"] == receive["outputs"][0]["outputs"]
