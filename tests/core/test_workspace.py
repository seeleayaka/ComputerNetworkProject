"""Data-only editing and exact round trips through the live, trusted runner."""
from copy import deepcopy
import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest

from netsim.runner.provider import local_provider
from netsim.service import app, files, planning
from netsim.wire import WireError
from netsim.wire.calls import input_digest
from tests.core.lab_cases import cases
from tests.core.test_lab import lab, rows, run, sample
from tests.core.test_service import get, loopback, read, session


def example():
    return json.loads((Path(__file__).resolve().parents[2] / "contracts/v2/frame.prepare.json").read_bytes())


def capture(request, run_id="live"):
    p = planning.prepare(request)["project"]
    return dict(v=1, type="run.completed", runId=run_id, payload=run(p))


def archive(request, name="一轮"):
    return files.record(dict(request=request, message=capture(request), name=name))


def test_explicit_record_is_frozen_and_cannot_be_rerun_on_open(monkeypatch):
    req = example()
    record = archive(req)
    req["snapshot"]["plans"][0]["inputs"][0]["startMs"] += 10
    assert record["request"] != req
    with pytest.raises(WireError, match="摘要"):
        files.record(dict(request=req, message=record["message"], name="另一轮"))
    monkeypatch.setattr(app, "run_project", lambda *args, **kwargs: pytest.fail("unexpected execution"))
    data = files.open_file({"file": record})
    assert data["readOnly"] and data["message"] == record["message"]
    assert data["project"]["settings"]["captureBuiltins"]
    assert rows(data["message"]["payload"], "LAB_OUTPUT")[0]["nodeId"] == "B"
    assert not rows(data["message"]["payload"], "SEND")
    assert files.open_file({"file": data["message"]})["canRecompute"] is False
    record["message"]["payload"]["events"][0]["data"]["body"]["payload"] = "99"
    with pytest.raises(WireError):
        files.open_file({"file": record})


def test_temporary_sequence_matches_named_plan_without_mutation():
    project = lab()
    tasks = project["lab"]["inputs"]
    snapshot = files.migrate(project)
    snapshot["project"]["runtime"]["addressing"] = "explicit"
    copy = deepcopy(snapshot)
    for i in range(1, 4):
        req = dict(snapshot=snapshot, temporary=dict(inputs=tasks[:i]))
        result = capture(req)["payload"]
        assert len(rows(result, "SWITCH")) == i
        if i > 1:
            assert result["events"][:len(previous)] == previous
        previous = result["events"]
    named = dict(snapshot=snapshot, planId="current")
    assert capture(named)["payload"] == result
    assert [e["data"]["outputs"] for e in rows(result, "SWITCH")] == [["p2", "p3"], ["p1"], ["p2"]]
    assert snapshot == copy
    named["temporary"] = dict(inputs=[tasks[0]])
    with pytest.raises(WireError, match="重复"):
        planning.prepare(named)


def test_topology_round_trip_excludes_protocol_state():
    p = sample("campus.project.json")
    original = deepcopy(p)
    t = files.topology(dict(project=p))
    assert set(t) == {"format", "version", "nodes", "links"} and t["links"] == p["links"]
    assert all(set(n) == {"id", "type", "x", "y", "ports"} for n in t["nodes"])
    assert all(set(port) == {"id", "medium", "mtu", "mac"} for n in t["nodes"] for port in n["ports"])
    blank = files.open_file(dict(file=t))["snapshot"]
    assert blank["plans"] == []
    assert not blank["project"].get("programs")
    assert all(port["ip"] is port["bits"] is port["gateway"] is None
               for n in blank["project"]["nodes"] for port in n["ports"])
    assert files.topology(dict(project=blank["project"])) == t and p == original
    t["nodes"][0]["ports"][0]["ip"] = "10.0.0.1"
    with pytest.raises(WireError):
        files.open_file(dict(file=t))


@pytest.mark.parametrize("key,p", list(cases()), ids=[key for key, _ in cases()])
def test_legacy_evidence_survives_migration(key, p):
    original = deepcopy(p)
    data = files.open_file(dict(file=p))
    req = dict(snapshot=data["snapshot"], planId=data["planId"])
    prepared = planning.prepare(req)
    assert prepared["inputDigest"] == input_digest(p)
    old = run(p)
    assert run(prepared["project"]) == old
    assert original == p


def test_old_scene_overlays_and_capture_flags_survive():
    p = lab()
    p["settings"].pop("captureBuiltins")
    p["settings"]["captureInputs"] = False
    scene = dict(name="三帧之后断链", devices={}, settings=p["settings"],
                 lab=deepcopy(p["lab"]), actions=[dict(tMs=350, linkId="LA", up=False)], flows=[])
    p["scenes"] = [scene]
    snapshot = files.migrate(p)
    assert len(snapshot["plans"]) == 2
    for key, count in (("current", 0), ("scene1", 1)):
        prepared = planning.prepare(dict(snapshot=snapshot, planId=key))["project"]
        assert prepared["settings"] == p["settings"]
        assert len(rows(run(prepared), "LINK")) == count
    assert scene["lab"]["inputs"]


def test_cross_network_import_is_atomic_and_detects_conflicts():
    source = files.migrate(lab())
    target = deepcopy(source)
    target["plans"] = []
    before = deepcopy(target)
    body = dict(source=source, snapshot=target, planId="current")
    imported = files.import_plan(body)["snapshot"]
    assert imported["plans"] == source["plans"] and target == before
    with pytest.raises(WireError, match="冲突"):
        files.import_plan(dict(body, snapshot=imported))
    target["project"]["programs"][0]["source"] += "\n"
    with pytest.raises(WireError, match="同名异码"):
        files.import_plan(body)
    target["project"]["programs"] = source["project"]["programs"]
    target["project"]["nodes"][0]["ports"][0]["id"] = "other"
    with pytest.raises(WireError, match="不存在"):
        files.import_plan(body)


def test_unconfigured_task_can_start_at_the_actual_input_layer():
    req = example()
    req["snapshot"]["project"].pop("lab")
    p = planning.prepare(req)["project"]
    assert p["lab"]["enabled"] == ["ethernet"]
    assert all(v["ip"] is None for n in p["nodes"] for v in n["ports"])
    req.pop("planId")
    req["snapshot"]["plans"] = []
    assert run(planning.prepare(req)["project"])["events"] == []


@pytest.mark.parametrize("key,limit", [("nodes", 32), ("links", 48), ("plans", 25)])
def test_nested_capacity_errors_keep_the_full_path_and_correctable_limit(key, limit):
    req = example()
    snapshot = req["snapshot"]
    container = snapshot if key == "plans" else snapshot["project"]
    container[key] = [container[key][0]] * (limit + 1)
    field = "/plans" if key == "plans" else "/project/" + key
    for call, body, prefix in ((planning.prepare, req, "/snapshot"), (files.open_file, dict(file=snapshot), "")):
        with pytest.raises(WireError) as exc:
            call(body)
        assert exc.value.code == "LIMIT" and exc.value.path == prefix + field
        assert str(limit) in exc.value.message


def test_batch_preflight_is_atomic_and_keeps_initial_state():
    req = example()
    before = deepcopy(req)
    variable = "link.L.delayMs"
    result = planning.batch(dict(request=req, variable=variable, values=[1, 200, 500]))
    for group in result["groups"]:
        prepared = planning.prepare(dict(req, variation=dict(variable=variable, value=group["value"])))
        assert group["inputDigest"] == prepared["inputDigest"]
        assert prepared["project"]["links"][0]["delayMs"] == group["value"]
    for values in ([1], [1, 1], [1, 1001], [1, True], list(range(13))):
        with pytest.raises(WireError):
            planning.batch(dict(request=req, variable=variable, values=values))
    assert req == before


def test_legacy_unpaired_replay_and_library_never_authorize_a_run():
    p = sample("lan3.project.json")
    data = dict(format="python-lab-replay", version=1, project=p,
                message=dict(v=1, type="run.completed", runId="old", payload=run(p)))
    data["message"]["payload"].pop("inputDigest")
    item = files.open_file(dict(file=data))
    assert item["readOnly"] and not item["canRecompute"]
    p["links"][0]["delayMs"] += 1
    with pytest.raises(WireError):
        files.open_file(dict(file=data))
    lib = json.loads((app.CONTRACTS / "protocols/arp.library.json").read_bytes())
    result = files.open_file(dict(file=lib))
    assert result["kind"] == "library" and "trusted" not in result


def post(route, body, *, origin=None):
    req = Request(app.ORIGIN + "/api/v2/" + route, data=json.dumps(body, ensure_ascii=False).encode(),
                  headers={"Content-Type": "application/json", "Origin": origin or app.ORIGIN})
    with build_opener(ProxyHandler({})).open(req, timeout=10) as response:
        assert "no-store" in response.headers["Cache-Control"]
        return json.load(response)


def run_live(ws, key, project):
    ws.send(json.dumps(app.message("run.start", key, project=project, trusted=True)))
    assert read(ws)["type"] == "run.accepted"
    message = read(ws, 20)
    assert message["type"] == "run.completed", message
    return message


def test_v2_live_from_preparation_to_readonly_playback():
    with loopback(True, local_provider()), session() as ws:
        catalog = get("/api/v2/catalog")
        assert len(catalog["protocols"]) == 16 and len(catalog["meters"]) == 8
        req = example()
        assert get("/contracts/v2/frame.prepare.json") == req
        view = post("prepare", req)
        assert view["plan"]["nodes"]["A"]["ports"]["e0"]["ip"] is None
        message = run_live(ws, "frame", view["project"])
        saved = post("files/record", dict(request=req, message=message, name="未配 IP"))
        assert post("files/open", dict(file=saved))["message"] == message
        assert get("/api/v1/health")["status"] == "ready"
        assert post("files/topology", dict(project=view["project"]))["format"] == "netlab-topology"
        with pytest.raises(HTTPError) as err:
            post("prepare", dict(req, planId="missing"))
        assert err.value.code == 422 and json.load(err.value)["detail"]["path"] == "/planId"
        with pytest.raises(HTTPError) as err:
            post("prepare", req, origin="https://example.org")
        assert err.value.code == 403
        assert run_live(ws, "again", view["project"])["payload"] == message["payload"]
