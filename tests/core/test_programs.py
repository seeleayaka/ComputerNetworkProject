"""Program construction and location independent of a particular protocol stack."""

import pytest

from netsim.api import BadDecision, check_rip
from netsim.runner.programs import WorkerError, load_programs, program_failure
from netsim.wire import validate_message


def project(source):
    return {
        "nodes": [
            {"id": "R2", "bindings": {"rip": "local"}},
            {"id": "Host", "bindings": {}},
            {"id": "R1", "bindings": {"rip": "local"}},
        ],
        "programs": [
            {"id": "unused", "source": "this will not compile!"},
            {"id": "local", "source": source},
        ],
    }


def test_globals_classes_instances_and_unbound_versions():
    programs = load_programs(project("""
state = []
class Program:
    count = 0
    def on_entry(self, *args):
        state.append(1)
        type(self).count += 1
        return len(state), self.count
"""))
    assert list(programs) == ["Host", "R1", "R2"]
    assert programs["Host"] == {}
    first, second = programs["R1"]["rip"], programs["R2"]["rip"]
    assert type(first) is not type(second)
    assert first.on_entry() == (1, 1)
    assert first.on_entry() == (2, 2)
    assert second.on_entry() == (1, 1)


@pytest.mark.parametrize("source", [
    "Program = lambda: None",
    "class Program: pass",
    "class Program:\n    def __init__(self, a): pass",
    "class Program:\n    def on_entry(self): pass",
    "class Program:\n    async def on_entry(self, *args): pass",
    "class Program:\n    def on_entry(self, *args): yield 1",
])
def test_binding_must_be_a_synchronous_program(source):
    with pytest.raises(WorkerError) as caught:
        load_programs(project(source))
    error = caught.value.payload
    assert error["code"] == "PROGRAM_RUNTIME"
    assert error["path"] == "/programs/1/source" and error["nodeId"] == "R1"
    assert error["programId"] == "local"
    validate_message({"type": "run.error", "v": 1, "runId": "test", "payload": error})


def test_rip_invalid_decision_identifies_actual_instance():
    programs = load_programs(project("""class Program:
    def on_entry(self, *args):
        return dict(action="install", metric=16, reason="错误度量")
"""))
    with pytest.raises(BadDecision) as bad:
        check_rip(programs["R2"]["rip"], "p1", "10.0.0.2",
                  {"prefix": "192.168.1.0/24", "metric": 1}, None, 500)
    error = program_failure(bad.value).payload
    assert error["code"] == "BAD_DECISION"
    assert error["nodeId"] == "R2" and error["line"] == 2
    assert "p1" in error["message"] and "500" in error["message"]


def test_constructor_failure_and_utf8_limit_are_located():
    with pytest.raises(WorkerError) as caught:
        load_programs(project("class Program:\n    def __init__(self):\n        1 / 0"))
    assert caught.value.payload["line"] == 3
    with pytest.raises(WorkerError) as caught:
        load_programs(project("#" + "字" * 22_000))
    assert caught.value.payload["code"] == "LIMIT"
    assert caught.value.payload["path"] == "/programs/1/source"
