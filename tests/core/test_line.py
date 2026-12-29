"""Run a genuine digital hop with no ARP, network, transport or application service."""
from copy import deepcopy

import pytest

from netsim.api import Registry
from netsim.extract import extract
from netsim.hardware import CONTRACTS
from netsim.hardware.observe import verify_project
from netsim.runner.chain import chain
from netsim.runner.engine import simulate
from netsim.runner.programs import WorkerError, load_programs
from netsim.wire import WireError, validate_message, validate_project
from netsim.wire.files import read_json


class Probe:
    def __init__(self, ctx, bindings):
        self.ctx = ctx

    def on_start(self):
        if self.ctx.node_id == "H1":
            for value in (0xa5, 0x5a):
                self.ctx.send("eth0", bytes([value]) * 64)

    def on_link(self, *args): pass
    def on_send(self, *args): pass
    def on_frame(self, *args): pass
    def on_timer(self, *args): pass


def project():
    p = read_json(CONTRACTS / "protocols/two-host.project.json")
    p["settings"].update(captureInputs=True, captureBuiltins=True)
    p["flows"] = []
    p["protocols"] = read_json(CONTRACTS / "experiments/line-peer.experiment.json")["protocols"]
    return p


def run(p):
    validate_project(p)
    registry = Registry()
    registry.register("host", Probe)
    registry.support_device_roles()
    result = simulate(p, load_programs(p), registry=registry)
    message = dict(v=1, type="run.completed", runId="line", payload=result)
    validate_message(message)
    verify_project(p, result)
    return message


def test_queue_carries_independent_packed_signals_without_changing_the_information_rate():
    p = project()
    message = run(p)
    events = message["payload"]["events"]
    assert message["payload"]["metrics"]["sent"] == 0
    assert {e["kind"] for e in events} == {"PROTOCOL", "TX", "RX"}
    calls = [e for e in events if e["kind"] == "PROTOCOL"]
    sent = [e["data"] for e in calls if e["data"]["role"] == "send"]
    received = [e["data"] for e in calls if e["data"]["role"] == "receive"]
    for i, (logical, levels) in enumerate([("a5", "9966"), ("5a", "6699")]):
        tx, rx = sent[i], received[i]
        assert tx["outputs"]["raw"] == rx["inputs"]["raw"] == levels * 64
        assert tx["inputs"]["payload"] == rx["outputs"]["payload"] == logical * 64
    extracted = extract(message, p, seq=calls[-1]["seq"], part="experiment")
    assert chain(dict(experiment=extracted))["steps"][0]["differences"] == []
    del p["protocols"]
    direct = run(p)["payload"]["events"]
    assert [(e["tMs"], e["data"]) for e in events if e["kind"] == "TX"] == [
        (e["tMs"], e["data"]) for e in direct if e["kind"] == "TX"]
    assert all(e["data"]["builtin"] for e in direct if e["kind"] == "PROTOCOL")


@pytest.mark.parametrize("idx,role", [(0, "send"), (1, "receive")])
def test_local_disable_on_only_one_end(idx, role):
    p = project()
    p["nodes"][idx]["protocolRoles"] = {"line": {role: None}}
    events = run(p)["payload"]["events"]
    assert [e["data"]["reason"] for e in events if e["kind"] == "DROP"] == ["disabled_line_" + role] * 2
    assert sum(e["kind"] == "PROTOCOL_OFF" for e in events) == 2
    assert sum(e["kind"] == "RX" for e in events) == 2 * idx


@pytest.mark.parametrize("capture", [False, True])
def test_mismatched_receiver_stops_before_upper_layers_even_without_observation(capture):
    p = project()
    p["settings"].update(captureInputs=capture, captureBuiltins=capture)
    del p["protocols"]["roles"]["line"]["receive"]
    events = run(p)["payload"]["events"]
    assert [e["data"]["reason"] for e in events if e["kind"] == "DROP"] == ["line_decode_mismatch"] * 2


def test_drop_and_invalid_packed_length_and_tampered_replay():
    p = project()
    program = p["protocols"]["programs"][0]
    good = run(p)
    for field, role, name in [("inputs", "send", "payload"), ("outputs", "send", "raw"),
                              ("inputs", "receive", "raw"), ("outputs", "receive", "payload")]:
        message = deepcopy(good)
        data = next(e["data"] for e in message["payload"]["events"]
                    if e["kind"] == "PROTOCOL" and e["data"]["role"] == role)
        data[field][name] = "00" + data[field][name][2:]
        with pytest.raises(WireError):
            validate_message(message)
    program["source"] = program["source"].replace("if not payload:", "if payload:")
    assert [e["data"]["reason"] for e in run(p)["payload"]["events"]
            if e["kind"] == "DROP"] == ["line_encode_drop"] * 2
    program["source"] = project()["protocols"]["programs"][0]["source"].replace(
        "raw=bytes(signal)", "raw=bytes(signal[:1])")
    with pytest.raises(WorkerError) as caught:
        run(p)
    assert caught.value.payload["code"] == "BAD_DECISION"
    assert caught.value.payload["nodeId"] == "H1"


@pytest.mark.parametrize("programmed", [False, True])
@pytest.mark.parametrize("recorded", [False, True])
def test_queued_before_zero_sent_after_zero(programmed, recorded):
    p = project()
    p["settings"].update(warmupMs=100, captureInputs=recorded, captureBuiltins=recorded)
    p["links"][0]["rateKbps"] = 2
    if not programmed:
        del p["protocols"]
    msg = run(p)
    events = msg["payload"]["events"]
    tx, = [e for e in events if e["kind"] == "TX"]
    assert tx["parentSeq"] is None and tx["tMs"] == 156 and tx["data"]["queuedMs"] == 256
    assert tx["data"]["frameHex"] == "5a" * 64
    if programmed or recorded:
        levels = tx["data"]["preheatLevels"]
        assert levels == ("6699" if programmed else "5a") * 64
        if recorded:
            assert events[-1]["data"]["inputs"]["raw"] == levels
            tx["data"]["preheatLevels"] = "00" + levels[2:]
            with pytest.raises(WireError):
                validate_message(msg)
        del tx["data"]["preheatLevels"]
    else:
        assert "preheatLevels" not in tx["data"]
        tx["data"]["preheatLevels"] = tx["data"]["frameHex"]
    with pytest.raises(WireError):
        validate_message(msg)


def test_visible_encoder_cannot_be_replaced_with_a_preheat_sample():
    msg = run(project())
    tx = next(e for e in msg["payload"]["events"] if e["kind"] == "TX")
    tx["data"]["preheatLevels"] = "9966" * 64
    with pytest.raises(WireError):
        validate_message(msg)
