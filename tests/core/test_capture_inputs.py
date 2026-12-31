"""From whole-network observations back to detached, editable callback inputs."""
from copy import deepcopy
import json
import subprocess
import sys

import pytest

from netsim.extract import extract
from netsim.hardware import CONTRACTS
from netsim.runner.chain import chain
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.runner.roles import trial
from netsim.wire import WireError, validate_message


def bundle(*, capture=True, disabled=False):
    project = json.loads((CONTRACTS / "examples/lan3.project.json").read_bytes())
    library = json.loads((CONTRACTS / "protocols/arp.library.json").read_bytes())
    if disabled:
        library["roles"]["arp"]["responder"] = None
    project["protocols"] = library
    if capture:
        project["settings"]["captureInputs"] = True
    payload = simulate(project, load_programs(project))
    msg = dict(v=1, type="run.completed", runId="lab", payload=payload)
    return dict(format="python-lab-replay", version=1, message=msg, project=project)


def test_capture_preserves_events_and_history_and_reproduces_bridge_and_arp():
    replay = bundle()
    original = bundle(capture=False)
    stripped = deepcopy(replay["message"])
    del stripped["payload"]["sourceDigests"]
    for event in stripped["payload"]["events"]:
        event["data"].pop("inputs", None)
    assert original["message"] == stripped
    with pytest.raises(WireError, match="无输入"):
        extract(original)
    calls = extract(replay)
    assert {row["protocol"] for row in calls} == {"bridge", "arp"}
    first = next(r for r in calls if r["protocol"] == "bridge")
    assert extract(replay, seq=first["seq"])["inputs"]["fdb"] == {}
    for row in calls:
        seq = row["seq"]
        case = extract(replay, seq=seq)
        assert set(case) == {"protocol", "role", "callback", "inputs"}
        assert case["inputs"]["now_ms"] == row["tMs"]
        library = extract(replay, seq=seq, part="library")
        result = trial(dict(protocols=library, case=case))
        portable = extract(replay, seq=seq, part="experiment")
        assert "trusted" not in portable and "nodes" not in portable
        only, = chain(dict(experiment=portable))["steps"]
        assert only["differences"] == [] and only["result"] == result["result"]
        assert result["programId"] == row["programId"]
        assert result["result"] == extract(replay, seq=seq, part="result")
        if case["callback"] == "on_resolve":
            case["inputs"]["target_ip"] = case["inputs"]["local_ip"]
            changed = trial(dict(protocols=library, case=case))
            assert changed["result"]["action"] == "skip"
            assert extract(replay, seq=seq, part="result")["action"] == "request"


def test_disabled_responder_and_ordinary_frames_are_not_invocations():
    replay = bundle(disabled=True)
    assert not any(r["role"] == "responder" for r in extract(replay))
    events = replay["message"]["payload"]["events"]
    for event in [next(e for e in events if e["kind"] == "TX"),
                  next(e for e in events if e["data"].get("role") == "responder")]:
        with pytest.raises(WireError, match="没有可复测"):
            extract(replay, seq=event["seq"])


@pytest.mark.parametrize("change", ["time", "removed", "input", "digest", "port", "switch", "unknown"])
def test_broken_records_rejected_before_trial(change):
    replay = bundle()
    msg = replay["message"]
    events = msg["payload"]["events"]
    frame = next(e["data"] for e in events if e["kind"] == "SWITCH")
    decision = next(e["data"] for e in events if e["kind"] == "PROTOCOL")
    if change == "time":
        frame["inputs"]["now_ms"] += 1
    elif change == "removed":
        del decision["inputs"]
    elif change == "input":
        decision["inputs"]["target_ip"] = "invalid"
    elif change == "digest":
        del msg["payload"]["sourceDigests"]
    elif change == "port":
        frame["inputs"]["ingress"] = "offline"
    elif change == "switch":
        frame["inputs"]["frame"]["dst"] = "02:00:00:ab:cd:ef"
    elif change == "unknown":
        decision["inputs"]["validate"] = "unexpected"
    with pytest.raises(WireError):
        validate_message(msg)


def test_exact_sources_and_capture_setting_must_match():
    replay = bundle()
    project = replay["project"]
    project["protocols"]["programs"][0]["source"] += "\n# edited"
    with pytest.raises(WireError, match="源码"):
        extract(replay)
    project["settings"]["captureInputs"] = False
    with pytest.raises(WireError, match="采集设置"):
        extract(replay)


@pytest.mark.parametrize("method,key,value", [
    ("on_resolve", "target_ip", "192.168.99.21"),
    ("on_resolve", "local_ip", "192.168.99.21"),
    ("on_request", "sender_ip", "192.168.99.21"),
    ("on_reply", "sender_mac", "02:00:00:11:22:33"),
])
def test_valid_looking_arp_inputs_must_agree_with_visible_requests_and_frames(method, key, value):
    replay = bundle()
    decision = next(e for e in replay["message"]["payload"]["events"]
                    if e["data"].get("callback") == method)
    decision["data"]["inputs"][key] = value
    with pytest.raises(WireError, match="ARP"):
        extract(replay, seq=decision["seq"])


@pytest.mark.parametrize("kwargs", [dict(seq=0), dict(seq=20000), dict(seq=True),
                                    dict(entry=1), dict(seq=3, entry=0), dict(part="library")])
def test_select_only_existing_calls(kwargs):
    with pytest.raises(WireError):
        extract(bundle(), **kwargs)


@pytest.mark.parametrize("detached", [True, False])
def test_arp_capture_cannot_detach_receive_or_change_both_request_labels(detached):
    replay = bundle()
    events = replay["message"]["payload"]["events"]
    if detached:
        decision = next(e for e in events if e["data"].get("callback") == "on_request")
        decision["parentSeq"] = None
        decision["data"]["inputs"]["sender_ip"] = "192.168.1.77"
    else:
        decision = next(e for e in events if e["data"].get("callback") == "on_resolve")
        operation = events[decision["seq"]]
        operation["data"]["targetIp"] = decision["data"]["inputs"]["target_ip"] = "192.168.1.77"
    with pytest.raises(WireError, match="ARP"):
        extract(replay, seq=decision["seq"], part="experiment")


def test_cli_never_runs_an_imported_source_or_overwrites_output(tmp_path):
    from netsim.wire.calls import input_digest, source_digests
    replay = bundle()
    replay["project"]["protocols"]["programs"][0]["source"] = "raise RuntimeError('must stay inert')"
    replay["message"]["payload"]["sourceDigests"] = source_digests(replay["project"])
    with pytest.raises(WireError, match="摘要"):
        extract(replay, seq=3)
    replay["message"]["payload"]["inputDigest"] = input_digest(replay["project"])
    path = tmp_path / "replay.json"
    out = tmp_path / "case.json"
    path.write_text(json.dumps(replay), encoding="utf-8")
    args = [sys.executable, "-m", "netsim", "extract", str(path), "--seq", "3", "--output", str(out)]
    subprocess.run(args, check=True, capture_output=True)
    assert json.loads(out.read_bytes()) == extract(replay, seq=3)
    before = out.read_bytes()
    assert subprocess.run(args, capture_output=True).returncode == 2
    assert out.read_bytes() == before
