"""Isolated protocol chains operate on declared outputs, not topology or scripts as wiring."""
from copy import deepcopy
import json

import pytest

from netsim.hardware import CONTRACTS
from netsim.runner.chain import _ipv4, chain
from netsim.wire import WireError, validate_experiment, validate_message
from netsim.wire.experiment import ChainResult

EXPERIMENTS = CONTRACTS / "experiments"


def example():
    return json.loads((EXPERIMENTS / "arp.experiment.json").read_bytes())


def steps(data):
    payload = dict(experiment=data, trusted=True)
    validate_message(dict(v=1, type="protocol.chain", runId="test", payload=payload))
    result = chain(payload)
    validate_message(dict(v=1, type="protocol.chain.completed", runId="test", payload=result))
    return result["steps"]


def marker():
    data = example()
    program = dict(id="ppp", protocol="ppp", name="marker", revision=1, source="""
class Program:
    def on_encode(self, payload, now_ms):
        if payload == b'!':
            return dict(action='drop', raw=None, reason='declined')
        return dict(action='send', raw=b'X'+payload, reason='marker')
    def on_decode(self, raw, now_ms):
        return dict(action='accept', payload=raw[1:], reason='accepted')
""")
    data["protocols"]["programs"].append(program)
    data["protocols"]["roles"]["ppp"] = dict(send="ppp", receive="ppp")
    send = dict(id="write", case=dict(protocol="ppp", role="send", callback="on_encode",
                inputs=dict(payload="0102", now_ms=0)))
    recv = dict(id="read", case=dict(protocol="ppp", role="receive", callback="on_decode",
                inputs=dict(raw={"$from": "write", "field": "raw"}, now_ms=1)), expect=dict(payload="0102"))
    data["steps"] = [send, recv, data["steps"][0]]
    return data


def test_refs_follow_actual_bytes_and_changes_are_field_level():
    data = marker()
    sent, received, unrelated = steps(data)
    assert sent["result"]["raw"] == received["inputs"]["raw"] == "580102"
    assert received["result"]["payload"] == "0102" and received["differences"] == []
    data["steps"][0]["case"]["inputs"]["payload"] = "ffee00"
    _, changed, same = steps(data)
    assert same == unrelated and received["result"]["payload"] == "0102"
    assert changed["result"]["payload"] == "ffee00" and changed["differences"] == ["payload"]


def test_missing_output_blocks_dependents_only_and_does_not_run_their_callbacks():
    data = marker()
    data["steps"][0]["case"]["inputs"]["payload"] = "21"
    inserted = deepcopy(data["steps"][0])
    inserted.update(id="after")
    inserted["case"]["inputs"]["payload"] = {"$from": "read", "field": "payload"}
    data["steps"].insert(2, inserted)
    sent, read, after, control = steps(data)
    assert sent["result"]["action"] == "drop"
    assert read["status"] == after["status"] == "blocked"
    assert (read["blockedBy"], read["blockedField"]) == ("write", "raw")
    assert after["blockedBy"] == "read" and read["result"] is read["inputs"] is None
    assert control["status"] == "completed"


def test_instance_scope_is_local_to_an_experiment_and_a_protocol_role():
    data = example()
    data["protocols"]["programs"][0]["source"] = """
class Program:
    def on_resolve(self, local_ip, target_ip, now_ms):
        self.n = getattr(self, "n", 0) + 1
        return dict(action="request", reason=str(self.n))
"""
    other = deepcopy(data["steps"][0])
    other.update(id="new", instance="other")
    data["steps"].append(other)
    for _ in range(2):
        rows = steps(data)
        assert [s["result"]["reason"] for s in rows] == ["1", "2", "1"]
        assert rows[1]["differences"] == ["action"]


@pytest.mark.parametrize("ref", [
    {"$from": "read", "field": "payload"}, {"$from": "peer", "field": "action"},
    {"$from": "write", "field": "source"}, {"$from": "absent", "field": "raw"},
    {"$from": "write", "field": "raw", "index": -1}, {"$from": "write", "field": "raw", "index": 0},
    {"$from": "write", "field": "raw", "view": "unknown"},
    {"$from": "write", "field": "action", "view": "byteLength"},
    {"$from": "write", "field": "raw", "expression": "ignored"}, {"$from": 1, "field": "raw"},
])
def test_wiring_is_closed_and_acyclic(ref):
    data = marker()
    data["steps"][1]["case"]["inputs"]["raw"] = ref
    with pytest.raises(WireError) as problem:
        validate_experiment(data)
    assert problem.value.path == "/steps/1/case/inputs/raw"


@pytest.mark.parametrize("change", ["duplicate", "empty", "long", "protocol", "wrong-key", "unknown-result",
                                     "trusted", "nested", "many"])
def test_reject_ambiguous_graphs_and_saved_trust(change):
    data = marker()
    first = data["steps"][0]
    if change == "duplicate":
        data["steps"][1]["id"] = first["id"]
    elif change == "empty":
        data["steps"] = []
    elif change == "long":
        data["steps"] *= 11
    elif change == "protocol":
        first["case"]["protocol"] = "udp"
    elif change == "wrong-key":
        first["case"]["inputs"]["validate"] = "oops"
    elif change == "unknown-result":
        first["expect"] = dict(bogus=0)
    elif change == "trusted":
        data["trusted"] = True
    elif change == "nested":
        v = "ff"
        for _ in range(19):
            v = [v]
        first["case"]["inputs"]["payload"] = v
    else:
        data["steps"][1]["case"]["inputs"]["raw"] = [{"$from": "write", "field": "raw"}] * 257
    with pytest.raises(WireError):
        validate_experiment(data)


def test_adapter_uses_actual_header_and_correct_length_excluding_link_padding():
    vectors = json.loads((CONTRACTS / "protocols/callback-cases.json").read_bytes())["cases"]
    ip = next(v["case"]["inputs"] for v in vectors
              if v["case"]["protocol"] == "ipv4" and v["case"]["role"] == "receive")
    packet = next(v["result"]["packets"][0] for v in vectors
                  if v["case"]["protocol"] == "ipv4" and v["case"]["role"] == "send")
    raw = bytes.fromhex(packet) + bytes(5)
    assert _ipv4(raw, "ipv4Header") == ip["header"]
    assert _ipv4(raw, "ipv4Payload") == ip["payload"]
    assert _ipv4(raw, "ipv4Piece") == dict(offset=0, mf=False, payload=ip["payload"])
    for altered in (raw[:15], raw[:-7], raw[:8] + b"!" + raw[9:]):
        with pytest.raises(WireError):
            _ipv4(altered, "ipv4Header")


def test_wrong_bytes_and_adapter_errors_point_to_the_corresponding_step():
    data = marker()
    data["steps"][1]["case"]["inputs"]["raw"]["view"] = "ipv4Payload"
    with pytest.raises(WireError, match="/steps/1/case/inputs/raw"):
        steps(data)
    data["steps"][0]["case"]["inputs"]["payload"] = "0a f"
    with pytest.raises(WireError, match="/steps/0/case/inputs"):
        steps(data)


@pytest.mark.parametrize("trusted", [False, 1, "true", None])
def test_chain_requires_new_explicit_consent(trusted):
    with pytest.raises(WireError) as error:
        validate_message(dict(v=1, type="protocol.chain", runId="test",
                              payload=dict(experiment=example(), trusted=trusted)))
    assert error.value.code == "UNTRUSTED"


def test_impossible_result_and_circular_block_rejected():
    rows = steps(marker())
    rows[0]["status"] = "blocked"
    rows[0].update(inputs=None, result=None, blockedBy="read", blockedField="payload")
    with pytest.raises(ValueError):
        ChainResult.model_validate(dict(steps=rows))
    rows = steps(marker())
    rows[1]["differences"] = ["nonexistent"]
    with pytest.raises(ValueError):
        ChainResult.model_validate(dict(steps=rows))
    rows = steps(marker())
    rows[0]["result"]["raw"] = "not hex"
    with pytest.raises(ValueError):
        ChainResult.model_validate(dict(steps=rows))


def test_expand_reference_limit_before_running_next_program():
    data = marker()
    data["protocols"]["programs"][-1]["source"] = """
class Program:
    def on_encode(self, payload, now_ms):
        return dict(action="send", raw=bytes(530000), reason="large")
"""
    with pytest.raises(WireError) as exc:
        steps(data)
    assert exc.value.code == "LIMIT" and exc.value.path == "/steps/1/case/inputs/raw"


def test_chain_limits_total_results_even_when_each_callback_fits():
    data = marker()
    data["protocols"]["programs"][-1]["source"] = """
class Program:
    def on_encode(self, payload, now_ms):
        return dict(action="send", raw=bytes(270000), reason="large")
"""
    # 31 replies occupy 16,740,000 hex characters plus metadata. One more
    # crosses the 16 MiB envelope even though no individual step exceeds 1 MiB.
    data["steps"] = [dict(data["steps"][0], id=f"write{i}") for i in range(32)]
    with pytest.raises(WireError) as exc:
        steps(data)
    assert exc.value.code == "LIMIT" and exc.value.path == "/steps/31"
