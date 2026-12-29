"""Layer-isolated experiments must execute without a topology or the C stack."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from netsim.api import check_protocol
from netsim.api.devices import Registry
from netsim.hardware import CONTRACTS
from netsim.runner.chain import chain
from netsim.service.experiments import presets
from netsim.wire import WireError, validate_experiment, validate_project
from netsim.wire.experiment import ChainResult
from netsim.wire.files import read_json


def experiment(name):
    return read_json(CONTRACTS / "experiments" / f"{name}.experiment.json")


def run(ex):
    validate_experiment(ex)
    answer = chain(dict(experiment=ex))
    ChainResult.model_validate(answer)
    return answer["steps"]


def test_each_layer_is_available_without_neighbors():
    # The full set is run against the reviewed C programs in recheck_layers.
    for name, protocol in [("line-peer", "line"), ("ethernet-peer", "ethernet"), ("ppp-peer", "ppp"),
                           ("ipv4-peer", "ipv4"), ("ipv4-pieces", "ipv4"), ("udp-peer", "udp"),
                           ("dns-peer", "dns")]:
        ex = experiment(name)
        assert set(ex) == {"format", "version", "protocols", "steps"}
        assert {s["case"]["protocol"] for s in ex["steps"]} == {protocol}
        assert len({s["instance"] for s in ex["steps"]}) >= 2
        if not ex["protocols"]["programs"]:
            # Only check signatures and references here. Do not run placeholder code.
            ex["protocols"]["programs"] = [
                dict(id="v1", protocol=protocol, name="签名检查", revision=1, source="")]
            ex["protocols"]["roles"] = {protocol: {s["case"]["role"]: "v1" for s in ex["steps"]}}
        validate_experiment(ex)
    assert {"line-peer", "dns-peer"} <= {key for key, _, _ in presets()}


@pytest.mark.parametrize("name", ["line-peer", "dns-peer"])
def test_all_new_examples_match_their_reference_callbacks(name):
    ex = experiment(name)
    rows = run(ex)
    vectors = read_json(CONTRACTS / "protocols/callback-cases.json")["cases"]
    for row in rows:
        assert row["status"] == "completed" and row["differences"] == []
        reference, = [v for v in vectors if all(
            v["case"][field] == row[field] for field in ("protocol", "role", "callback"))]
        assert dict(row["inputs"], now_ms=100) == reference["case"]["inputs"]
        assert row["result"] == reference["result"]


def test_manchester_roundtrip_all_bytes_and_reject_invalid_transitions():
    ex = experiment("line-peer")
    payload = bytes(range(256)).hex()
    ex["steps"][0]["case"]["inputs"]["payload"] = payload
    first, second = run(ex)
    assert first["result"]["raw"] == second["inputs"]["raw"]
    assert first["result"]["raw"].startswith("5555") and first["result"]["raw"].endswith("aaaa")
    assert second["result"]["payload"] == payload
    for broken in ("", "55", "0055", "ff66"):
        ex["steps"][1]["case"]["inputs"]["raw"] = broken
        assert run(ex)[1]["result"]["action"] == "drop"
    ex = experiment("line-peer")
    ex["steps"][0]["case"]["inputs"]["payload"] = ""
    drop, blocked = run(ex)
    assert drop["result"]["action"] == "drop"
    assert blocked["status"] == "blocked" and blocked["result"] is None


def test_dns_message_changes_propagate_both_ways_and_unmatched_answers_are_ignored():
    ex = experiment("dns-peer")
    query, reply, client = [step["case"]["inputs"] for step in ex["steps"]]
    query["name"] = client["name"] = "w" * 61 + ".x"
    query["txid"] = client["txid"] = 65535
    reply["answer_ip"] = None
    a, b, c = run(ex)
    assert a["result"]["raw"] == b["inputs"]["raw"] and a["result"]["raw"].startswith("ffff0100")
    assert b["result"]["raw"] == c["inputs"]["raw"] and c["inputs"]["raw"].startswith("ffff8183")
    assert c["result"]["action"] == "not_found" and c["result"]["address"] is None
    client["txid"] = 0
    assert run(ex)[-1]["result"]["action"] == "ignore"
    client["txid"], client["name"] = 65535, "different.test"
    assert run(ex)[-1]["result"]["action"] == "ignore"
    for raw in ("", "ffff", a["result"]["raw"] + "00", a["result"]["raw"][:24] + "c00c00010001"):
        reply["raw"] = raw
        _, ignored, blocked = run(ex)
        assert ignored["result"]["action"] == "ignore"
        assert blocked["status"] == "blocked" and blocked["blockedBy"] == "reply"


@pytest.mark.parametrize("field,value", [
    ("name", ""), ("name", "-a"), ("name", "a-.b"), ("name", ".a"), ("name", "a..b"),
    ("name", "a."), ("name", "a" * 64), ("name", "大.学"), ("name", "A"), ("name", "x\n"),
    ("txid", True), ("txid", -1), ("txid", 65536),
])
def test_dns_rejects_invalid_values_before_the_program(field, value):
    inputs = dict(name="lab.test", txid=1, now_ms=0)
    inputs[field] = value
    with pytest.raises(ValueError):
        check_protocol(SimpleNamespace(on_query=lambda *args: pytest.fail("用户程序不应被执行")),
                       "dns", "initiator", "on_query", **inputs)


def test_dns_requires_exact_ip_length_and_explicit_answer():
    project = read_json(CONTRACTS / "protocols/two-host.project.json")
    flow = project["flows"][0]
    flow.update(traffic=dict(kind="dns", name="lab.test", answerIp=None), ipBytes=54)
    validate_project(project)
    for change in (dict(ipBytes=53), dict(traffic=dict(kind="dns", name="lab.test")),
                   dict(traffic=dict(kind="dns", name="lab.test", answerIp="256.0.0.1"))):
        broken = deepcopy(project)
        broken["flows"][0].update(change)
        with pytest.raises(WireError):
            validate_project(broken)


def test_older_stacks_must_opt_in_to_dns_but_line_is_already_available():
    registry = Registry()
    assert registry.supports("line", "send") and registry.supports("line", "receive")
    assert not registry.supports_traffic("dns") and not registry.supports("dns", "initiator")
    registry.support_dns()
    assert registry.supports_traffic("dns")
    assert registry.supports("dns", "initiator") and registry.supports("dns", "responder")
    with pytest.raises(ValueError):
        registry.support_dns()
