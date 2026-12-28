"""Use real spawn processes, including on Windows, with a tiny local stack probe."""

import asyncio
import multiprocessing
import os

import pytest

from netsim.api import check_bridge
from netsim.hardware import CONTRACTS
from netsim.runner.worker import WorkerError, execute
from netsim.wire import LIMITS, WireError, loads_json, validate_message


def example(name):
    return loads_json((CONTRACTS / "examples" / name).read_text("utf-8"))


def bridge_project(statement):
    project = example("lan3.project.json")
    project["programs"][0]["source"] = (
        "class Program:\n"
        "    def on_frame(self, ingress, frame, ports, fdb, now_ms):\n"
        f"        {statement}\n"
    )
    return project


def probe(project, bindings):
    assert multiprocessing.get_start_method() == "spawn"
    frame = {"src": "02:00:00:00:00:01", "dst": "ff:ff:ff:ff:ff:ff", "ether_type": 0x806}
    choice = check_bridge(bindings["S1"]["bridge"], "p1", frame, ("p1", "p2"), {}, 50)
    return {
        "initial": {"nodes": {"S1": {"ports": {}, "fdb": [], "arp": [],
                                     "routes": [], "reassembly": []}}, "links": {}},
        "events": [], "endMs": 50, "build": f"probe-{os.getpid()}",
        "warnings": [choice["reason"]],
        "metrics": {"sent": 0, "delivered": 0, "lost": 0, "pending": 0,
                    "fragments": 0, "packets": []},
    }


def exhausted(project, bindings):
    raise WireError("/settings", "任务超过上限", code="LIMIT")


def invalid(project, bindings):
    return {"events": [], "metrics": {}}


def inspect_large_input(project, bindings):
    assert project["programs"][0]["name"] == "测" * 300_000
    return probe(project, bindings)


def excessive_events(project, bindings):
    return {"events": [None] * (LIMITS["maxEvents"] + 1)}


def child_ids():
    return {child.pid for child in multiprocessing.active_children() if child.name == "netsim-run"}


def failure(project, **kwargs):
    with pytest.raises(WorkerError) as caught:
        asyncio.run(execute(project, **kwargs))
    payload = caught.value.payload
    validate_message({"v": 1, "runId": "probe", "type": "run.error", "payload": payload})
    assert not child_ids()
    return payload


def test_spawn_new_interpreter_and_large_utf8_reply():
    project = bridge_project('return dict(learn=True, outputs=[], reason="转发" * 100_000)')
    first = asyncio.run(execute(project, simulator=probe))
    second = asyncio.run(execute(project, simulator=probe))
    assert first["warnings"] == second["warnings"] == ["转发" * 100_000]
    assert first["build"] != second["build"] != f"probe-{os.getpid()}"
    validate_message({"v": 1, "runId": "probe", "type": "run.completed", "payload": first})
    assert not child_ids()


def test_large_input_survives_spawn_and_limit_counts_utf8_bytes():
    project = example("lan3.project.json")
    project["programs"][0]["name"] = "测" * 300_000
    result = asyncio.run(execute(project, simulator=inspect_large_input))
    assert result["warnings"] == ["广播或未知目的，泛洪"]
    project["programs"][0]["name"] = "测" * 350_000
    assert failure(project, simulator=inspect_large_input)["code"] == "LIMIT"


def test_actual_syntax_error_matches_contract_before_loading_engine():
    assert failure(example("script.project.json")) == example("script.error.json")["payload"]


def test_topology_preflight_precedes_program_execution():
    project = example("script.project.json")
    project["nodes"][0]["ports"][0]["ip"] = "192.168.1.255"
    problem = failure(project)
    assert problem["code"] == "INVALID_PROJECT"
    assert problem["path"] == "/nodes/0/ports/0/ip"


@pytest.mark.parametrize("statement,code,line", [
    ("raise ValueError('/home/private/source.py')", "PROGRAM_RUNTIME", 3),
    ("raise SystemExit(42)", "PROGRAM_RUNTIME", 3),
    ("return dict(learn=True, outputs=[ingress], reason='回送')", "BAD_DECISION", 2),
])
def test_callback_error_is_located_and_redacted(statement, code, line):
    error = failure(bridge_project(statement), simulator=probe)
    assert error["code"] == code
    assert error["line"] == line and error["path"] == "/programs/0/source"
    assert error["nodeId"] == "S1" and error["programId"] == "bridge-learn-v1"
    assert "private" not in error["message"] and "Traceback" not in error["message"]


@pytest.mark.parametrize("simulator,code", [
    (exhausted, "LIMIT"), (excessive_events, "LIMIT"), (invalid, "INTERNAL"),
])
def test_engine_limits_and_invalid_results(simulator, code):
    assert failure(example("lan3.project.json"), simulator=simulator)["code"] == code


def test_abrupt_exit_timeout_and_result_byte_limit():
    project = bridge_project("import os; os._exit(3)")
    assert failure(project, simulator=probe)["code"] == "INTERNAL"
    project = bridge_project("while True: pass")
    assert failure(project, simulator=probe, timeout_ms=300)["code"] == "TIMEOUT"
    project = bridge_project('return dict(learn=True, outputs=[], reason="大" * 6_000_000)')
    assert failure(project, simulator=probe)["code"] == "LIMIT"


def test_cancellation_reaps_child_before_rerun():
    async def run():
        task = asyncio.create_task(execute(bridge_project("while True: pass"), simulator=probe))
        await asyncio.sleep(0.05)
        assert child_ids()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert not child_ids()
        result = await execute(example("lan3.project.json"), simulator=probe)
        assert result["warnings"] == ["广播或未知目的，泛洪"]
        assert not child_ids()

    asyncio.run(run())
