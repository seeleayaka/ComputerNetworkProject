"""A failed round stops at its real callback. No invented end states."""
from copy import deepcopy
import json

import pytest

from netsim.runner.programs import load_programs
from netsim.runner.provider import StackProvider, local_provider
from netsim.runner.worker import _failed_reply
from netsim.service import files, planning
from netsim.service.observations import observe
from netsim.wire import LIMITS, WireError, validate_message
from protocols import register_devices
from tests.core.test_call_evidence import project
from tests.core.test_explicit import campus
from tests.core.test_lab import lab, rows, run
from tests.core.test_service import loopback, read, session
from tests.core.test_workspace import post, run_live


def broken(statement='raise RuntimeError("private-text")'):
    p = lab()
    p["runtime"] = dict(addressing="explicit")
    source = p["programs"][0]
    source["source"] = source["source"].replace(
        "        port =", f"        if now_ms > 150:\n            {statement}\n        port =")
    return p


def diagnostic(p):
    provider = StackProvider("protocols-v1", register_devices)
    with pytest.raises(Exception) as caught:
        provider(p, load_programs(p))
    error = json.loads(_failed_reply(caught.value, "run.start", p, provider))["error"]
    message = dict(v=1, type="run.error", runId="interrupted", payload=error)
    validate_message(message)
    return message


@pytest.mark.parametrize("statement,code,line", [
    ('raise RuntimeError("private-text")', "PROGRAM_RUNTIME", 4),
    ("return {}", "BAD_DECISION", 2),
])
def test_valid_prefix_has_real_time_and_no_future_or_final_metrics(statement, code, line):
    p = broken(statement)
    m = diagnostic(p)
    details = m["payload"]
    assert details["code"] == code and details["line"] == line
    assert details["context"] == dict(tMs=202, protocol="bridge", role="forward", callback="on_frame",
                                      portId="p2", traceId="input-second-1", evidence="prefix")
    assert details["nodeId"] == "S1" and details["path"] == "/programs/0/source"
    assert details["programId"] == "bridge-learn-v1"
    raw = json.dumps(m).lower()
    assert all(k not in raw for k in ("private-text", "traceback", '"source":'))
    partial = details["partial"]
    assert partial["endMs"] == 202 and "metrics" not in partial
    assert len(rows(partial, "LAB_INPUT")) == 2
    assert len(rows(partial, "SWITCH")) == len(rows(partial, "LAB_OUTPUT")) == 1
    normal = run(dict(lab(), runtime=p["runtime"]))
    assert partial["events"] == normal["events"][:len(partial["events"])]
    b = dict(message=m, project=p)
    reading = observe(b)
    assert reading["cursor"]["interrupted"] and not reading["cursor"]["complete"]
    assert reading["cursor"]["tMs"] == 202 and reading["verifiedInput"]
    assert len(reading["state"]["nodes"]["S1"]["fdb"]) == 1
    assert not observe(dict(b, seq=0))["state"]["nodes"]["S1"]["fdb"]
    assert reading["actions"][-1]["status"] == "scheduled"
    with pytest.raises(WireError):
        files.record(dict(request=dict(snapshot=files.migrate(p), planId="current"), name="X", message=m))
    with pytest.raises(WireError):
        observe(dict(message=m, project=dict(lab(), runtime=p["runtime"])))


def test_rip_and_extension_roles_and_pending_packet_remain_distinct():
    p = campus()
    program = p["programs"][-1]
    program["source"] = program["source"].replace("        def decide", "        raise ValueError\n        def decide")
    error = diagnostic(p)["payload"]
    assert error["context"]["callback"] == "on_entry"
    assert error["context"]["portId"] == "ppp12" and error["nodeId"] == "R2"
    p = project("19-temperature")
    program = p["extensions"][0]["programs"][0]
    key = "    def on_receive(self, raw, meta):"
    program["source"] = program["source"].replace(key, key + '\n        raise ValueError("private-text")')
    m = diagnostic(p)
    error = m["payload"]
    assert error["context"]["callback"] == "on_receive"
    assert error["context"]["protocol"] == "temperature" and error["nodeId"] == "West"
    assert error["programId"] == program["id"] and "private-text" not in json.dumps(m)
    assert rows(error["partial"], "SEND") and not rows(error["partial"], "LOST")
    view = observe(dict(message=m, project=p))
    assert view["totals"]["sent"] == 1 and view["totals"]["lost"] == 0
    assert not view["cursor"]["complete"]


def test_invalid_reference_cannot_be_presented_or_promoted():
    m = diagnostic(broken())
    for change in ("parent", "time", "port", "metrics", "completed"):
        altered = deepcopy(m)
        data = altered["payload"]
        if change == "parent":
            data["partial"]["events"][0]["parentSeq"] = 1
        elif change == "time":
            data["context"]["tMs"] = 0
        elif change == "port":
            data["context"]["portId"] = "absent"
        elif change == "metrics":
            data["partial"]["metrics"] = {}
        else:
            altered.update(type="run.completed", payload=data["partial"])
        with pytest.raises(WireError):
            validate_message(altered)


def test_unavailable_evidence_never_turns_into_empty_success(monkeypatch):
    p = broken()
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    m = diagnostic(p)
    assert "sourceDigests" not in m["payload"]["partial"]
    assert not observe(dict(message=m))["verifiedInput"]
    size = len(json.dumps(m, ensure_ascii=False, separators=(",", ":")).encode())
    monkeypatch.setitem(LIMITS, "maxResultBytes", size - 1)
    m = diagnostic(p)
    assert "partial" not in m["payload"] and m["payload"]["context"]["evidence"] == "size"
    with pytest.raises(WireError):
        observe(dict(message=m))


def test_no_post_warmup_evidence_when_failure_happens_before_zero():
    p = campus()
    p["settings"]["warmupMs"] = 1000
    program = p["programs"][-1]
    program["source"] = program["source"].replace("        def decide", "        raise ValueError\n        def decide")
    error = diagnostic(p)["payload"]
    assert error["context"]["evidence"] == "warmup" and error["context"]["tMs"] < 0
    assert "partial" not in error


def test_live_denial_reconnect_failure_and_new_run_are_independent():
    p = broken()
    req = dict(snapshot=files.migrate(p), planId="current")
    assert planning.prepare(req)["project"]["programs"] == p["programs"]
    with loopback(True, local_provider()):
        with session() as ws:
            assert post("prepare", req)["sourceDigests"].get(p["programs"][0]["id"])
            ws.send(json.dumps(dict(v=1, type="run.start", runId="denied", payload=dict(project=p, trusted=False))))
            assert read(ws)["payload"]["code"] == "UNTRUSTED"
        with session() as ws:
            assert post("files/open", dict(file=req["snapshot"]))["snapshot"] == req["snapshot"]
            ws.send(json.dumps(dict(v=1, type="run.start", runId="reviewed", payload=dict(project=p, trusted=True))))
            assert read(ws)["type"] == "run.accepted"
            result = read(ws, 20)
            assert result["type"] == "run.error" and result["payload"]["context"]["tMs"] == 202
            view = post("observe", dict(project=p, message=result))
            assert view["cursor"]["interrupted"] and view["counts"]["SWITCH"] == 1
            corrected = dict(lab(), runtime=p["runtime"])
            ok = run_live(ws, "fixed", corrected)
            assert len(rows(ok["payload"], "SWITCH")) == 3
            assert post("observe", dict(project=p, message=result)) == view
