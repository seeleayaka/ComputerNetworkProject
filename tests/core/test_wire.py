"""Boundary tests for the public v1 parser, project and WebSocket contracts."""

from copy import deepcopy
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator

from netsim.wire import LIMITS, WireError, loads_json, validate_message, validate_project
from netsim.wire.__main__ import schemas

EXAMPLES = Path(__file__).resolve().parents[2] / "contracts" / "v1" / "examples"


def example(name):
    return loads_json((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))


def test_checked_in_schemas_and_standalone_consumers():
    for path, generated in schemas():
        assert path.read_text(encoding="utf-8") == generated
        schema = loads_json(generated)
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        if path.parent.name == "v2":
            from netsim.service.files import topology
            from tests.core.test_workspace import archive, example as frame

            request = frame()
            snapshot = request["snapshot"]
            samples = {
                "topology": lambda: topology({"project": snapshot["project"]}),
                "snapshot": lambda: snapshot,
                "prepare": lambda: request,
                "record": lambda: archive(request),
            }
            value = samples[path.name.split(".")[0]]()
            validator.validate(value)
            assert not validator.is_valid(dict(value, trusted=True))
            continue
        if path.name == "interface.schema.json":
            field = {"key": "seq", "name": "序号", "type": "u16", "initial": 0}
            validator.validate({"fields": [field], "signals": [{"key": "sample", "name": "读数"}]})
            assert not validator.is_valid({"fields": [dict(field, type="unknown")]})
            assert not validator.is_valid({"signals": [{"key": "sample"}]})
            continue
        if path.name == "study.schema.json":
            study = example("lan3.study")
            validator.validate(study)
            assert not validator.is_valid(dict(study, rules=[]))
            assert not validator.is_valid(dict(study, rules=[{"metric": "sent", "op": "=="}]))
            continue
        if path.name == "experiment.schema.json":
            for sample in (EXAMPLES.parent / "experiments").glob("*.experiment.json"):
                validator.validate(loads_json(sample.read_text(encoding="utf-8")))
            continue
        if path.name == "reference.schema.json":
            validator.validate({"$from": "sendIP", "field": "packets", "index": 0, "view": "ipv4Header"})
            assert not validator.is_valid({"$from": "sendIP", "field": "packets", "index": -1})
            continue
        if path.name == "protocols.schema.json":
            for sample in (EXAMPLES.parent / "protocols").glob("*.library.json"):
                validator.validate(loads_json(sample.read_text(encoding="utf-8")))
            continue
        if path.name == "project.schema.json":
            for name in ("blank.project", "lan3.project", "script.project"):
                validator.validate(example(name))
            project = example("lan3.project")
            project["settings"]["unknown"] = True
            assert not validator.is_valid(project)
        else:
            for name in ("run.start", "run.accepted", "run.completed", "invalid-port.error", "script.error"):
                value = example(name)
                validator.validate(value)
                assert validate_message(value).model_dump(exclude_unset=True) == value
            result = example("run.completed")
            del result["payload"]["events"][0]["data"]["ttl"]
            assert not validator.is_valid(result)


@pytest.mark.parametrize("raw", [
    '{"a":{"key":1,"key":2}}', '{"n":NaN}', '{"n":Infinity}', '{"n":1e999}', '[]', '{}{}',
])
def test_invalid_json_rejected_before_model_validation(raw):
    with pytest.raises(WireError):
        loads_json(raw)


def test_draft_keeps_unbound_slots_and_control_only_run_does_not_need_flows():
    project = example("lan3.project")
    project["flows"] = []
    project["nodes"][-1]["bindings"] = {}
    draft = deepcopy(project)
    validate_project(project, for_run=False)
    with pytest.raises(WireError, match="/nodes/3/bindings/bridge"):
        validate_project(project)
    assert project == draft
    project["nodes"][-1]["bindings"] = {"bridge": project["programs"][0]["id"]}
    validate_project(project)


@pytest.mark.parametrize(("path", "value"), [
    ("/version", True), ("/version", 2), ("/format", "old"),
    ("/nodes/0/x", float("inf")), ("/nodes/0/id", "constructor"),
    ("/nodes/1/id", "A"), ("/nodes/3/ports/0/id", "p2"),
    ("/nodes/0/ports/0/medium", "ppp"), ("/nodes/0/ports/0/mtu", 67),
    ("/nodes/1/ports/0/ip", "192.168.1.10"), ("/nodes/0/ports/0/ip", "256.1.2.3"),
    ("/nodes/1/ports/0/mac", "02:00:00:00:00:0A"), ("/nodes/0/ports/0/bits", 33),
    ("/nodes/3/bindings/bridge", "missing"), ("/programs/0/slot", "rip"),
    ("/programs/0/source", "import os\r\n"), ("/links/0/up", 1),
    ("/links/0/a/nodeId", "unknown"), ("/links/1/b/portId", "p1"),
    ("/links/0/rateKbps", "100"), ("/links/0/delayMs", 1001),
    ("/flows/0/count", 60), ("/flows/0/target", "S1"), ("/flows/0/target", "B"),
    ("/flows/0/startMs", 90001), ("/flows/0/ttl", 0), ("/flows/0/df", "false"),
    ("/actions", [{"tMs": 0, "linkId": "noLink", "up": True}]),
    ("/actions", [{"tMs": -1, "linkId": "LA", "up": True}]),
    ("/settings/coldArp", False), ("/settings/periodMs", 999),
    ("/settings/dropOnce", None), ("/settings/unexpected", None),
])
def test_invalid_inputs_rejected_by_project_and_run_start(path, value):
    message = example("run.start")
    obj = project = message["payload"]["project"]
    *parents, key = path.strip("/").split("/")
    for name in parents:
        obj = obj[int(name)] if isinstance(obj, list) else obj[name]
    obj[key] = value
    with pytest.raises(WireError) as project_error:
        validate_project(project)
    with pytest.raises(WireError) as message_error:
        validate_message(message)
    assert message_error.value.path == project_error.value.path


def test_injected_loss_and_warmup_references():
    project = example("lan3.project")
    drop = dict(flowId="flow-B-A", ordinal=1, nodeId="S1", portId="p1", fragmentIndex=2)
    project["settings"].update(coldArp=False, warmupMs=1650, dropOnce=drop)
    project["actions"] = [{"tMs": -1650, "linkId": "LA", "up": True}]
    validate_project(project)
    for key, value in (("flowId", "unknown"), ("ordinal", 2), ("portId", "p999"), ("fragmentIndex", 0)):
        project["settings"]["dropOnce"] = {**drop, key: value}
        with pytest.raises(WireError, match=f"/settings/dropOnce/{key}"):
            validate_project(project)


def test_source_and_frame_limits_count_utf8_bytes():
    project = example("lan3.project")
    program = project["programs"][0]
    program["source"] = "甲" * 21845 + "x"
    validate_project(project)
    program["source"] += "y"
    with pytest.raises(WireError) as error:
        validate_project(project)
    assert error.value.code == "LIMIT" and error.value.path == "/programs/0/source"
    program["source"] = ""
    program["name"] = "甲" * (LIMITS["maxInputBytes"] // 3)
    with pytest.raises(WireError) as error:
        validate_project(project)
    assert error.value.code == "LIMIT"


@pytest.mark.parametrize(("field", "limit"), [("nodes", 32), ("links", 48)])
def test_resource_limit_reported_before_duplicate_id(field, limit):
    project = example("lan3.project")
    project[field] = [project[field][0]] * (limit + 1)
    with pytest.raises(WireError) as error:
        validate_project(project)
    assert error.value.code == "LIMIT" and str(limit) in error.value.message


def test_session_and_cancel_envelopes():
    for tag, payload in [
        ("session.open", {"token": "abc"}),
        ("session.ready", {"build": "test", "limits": LIMITS}),
        ("run.cancel", {}),
        ("run.cancelled", {"reason": "user"}),
    ]:
        key = None if tag.startswith("session.") else "1 / 轮次"
        message = dict(v=1, type=tag, runId=key, payload=payload)
        validate_message(message)
        with pytest.raises(WireError):
            validate_message({**message, "runId": "wrong" if key is None else None})


@pytest.mark.parametrize("trusted", [False, 1, "true", None])
def test_trust_requires_explicit_boolean(trusted):
    message = example("run.start")
    message["payload"]["trusted"] = trusted
    with pytest.raises(WireError) as error:
        validate_message(message)
    assert error.value.code == "UNTRUSTED" and error.value.path is None


@pytest.mark.parametrize(("key", "value"), [
    ("code", "unknown"), ("line", 0), ("message", "Traceback (most recent call last)"),
    ("path", "/home/user/test.py"), ("message", r"C:\me\test.py"), ("message", "a\nb"),
    ("message", "x" * 513),
])
def test_failure_details_are_short_and_do_not_echo_raw_inputs(key, value):
    message = example("script.error")
    message["payload"][key] = value
    with pytest.raises(WireError) as error:
        validate_message(message)
    assert error.value.path is None
    assert str(value) not in str(error.value)


def test_optional_research_objective_is_not_a_protocol_selection():
    original = example("campus.project")
    note = {"layer": "network", "question": "断链后路由何时切换？"}
    annotated = dict(original, objective=note)
    parsed = validate_project(annotated)
    assert parsed.model_dump(exclude_unset=True) == annotated
    assert parsed.lab is None
    assert parsed.flows == validate_project(original).flows
    assert parsed.actions == validate_project(original).actions
    for invalid in [dict(note, layer="unknown"), dict(note, question="*" * 121),
                    dict(note, question="bad\nlabel"), dict(note, enabled=["rip"])]:
        with pytest.raises(WireError):
            validate_project(dict(original, objective=invalid))
