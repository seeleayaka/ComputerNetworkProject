"""M03–M10. Execute reviewed Python through the same dispatch as an integrated run."""
from copy import deepcopy
import json
from pathlib import Path

import pytest

pytest.importorskip("netsim.runner")

from netsim.api import Registry
from netsim.hardware import CONTRACTS
from netsim.report import report
from netsim.runner.programs import WorkerError, load_programs
from netsim.runner.provider import StackProvider
from netsim.wire import validate_project
from protocols import register_devices, wire

ROOT = Path(__file__).resolve().parents[2]
EXAMPLES = CONTRACTS / "protocols"
TEMPLATES = ROOT / "protocols/templates"


def load(name="two-host"):
    base = EXAMPLES if name == "two-host" else ROOT / "scenarios"
    return json.loads((base / f"{name}.project.json").read_bytes())


def choose(project, protocol, role, source=None):
    library = project.setdefault("protocols", dict(format="python-lab-protocols", version=1,
                                                    programs=[], roles={}))
    key = f"lab-{protocol}-{role}"
    if source is None:
        source = (TEMPLATES / (protocol + ".py")).read_text("utf-8")
    library["programs"].append(dict(id=key, protocol=protocol, name=key, revision=1, source=source))
    library["roles"].setdefault(protocol, {})[role] = key


def run(project):
    validate_project(project)
    before = deepcopy(project)
    result = StackProvider("protocols-v1", register_devices)(project, load_programs(project))
    assert project == before
    message = dict(v=1, type="run.completed", runId="test", payload=result)
    assert report(message, project=project)["metrics"] == result["metrics"]
    return result


def events(result, kind):
    return [e for e in result["events"] if e["kind"] == kind]


def hooks(result, protocol, role=None):
    return [e for e in events(result, "PROTOCOL") if e["data"]["protocol"] == protocol
            and (role is None or e["data"]["role"] == role)]


def policy(method, ret):
    return f"class Program:\n    def {method}(self, *args):\n        return dict({ret}, reason='对照')\n"


def test_ethernet_is_between_arp_and_the_wire_at_both_ends():
    project = load()
    project["protocols"] = json.loads((EXAMPLES / "arp.library.json").read_bytes())
    for role in ("send", "receive"):
        choose(project, "ethernet", role)
    result = run(project)
    assert result["metrics"]["delivered"] == 1
    assert [e["data"]["callback"] for e in events(result, "PROTOCOL")] == [
        "on_resolve", "on_encode", "on_decode", "on_request", "on_encode",
        "on_decode", "on_reply", "on_encode", "on_decode"]
    for tx in events(result, "TX"):
        cause = result["events"][tx["parentSeq"] - 1]
        assert cause["data"]["outputs"]["raw"] == tx["data"]["frameHex"]
    project["protocols"]["programs"][-1]["source"] = policy(
        "on_decode", "action='drop', src=None, dst=None, ether_type=None, payload=None")
    dropped = run(project)
    assert [e["data"]["callback"] for e in hooks(dropped, "arp")] == ["on_resolve"]
    assert len(events(dropped, "TX")) == 1
    assert not any(e["data"]["outcome"] == "learned" for e in events(dropped, "ARP"))
    assert dropped["metrics"]["packets"][0]["reason"] == "arp_timeout"


def test_ethernet_reencoding_changes_real_padding_and_switch_port_observations():
    project = load("lan3")
    baseline = run(project)
    template = (TEMPLATES / "ethernet.py").read_text("utf-8")
    choose(project, "ethernet", "send", template.replace('b"\\0"', 'b"X"'))
    choose(project, "ethernet", "receive")
    result = run(project)
    assert result["metrics"] == baseline["metrics"]
    tx = events(result, "TX")[0]
    assert tx["data"]["frameHex"] != events(baseline, "TX")[0]["data"]["frameHex"]
    assert wire.read_ethernet(bytes.fromhex(tx["data"]["frameHex"])).payload.endswith(b"X" * 18)
    assert {e["portId"] for e in hooks(result, "ethernet", "send") if e["nodeId"] == "S1"} == {
        "p1", "p2", "p3"}
    assert not any(e["nodeId"] == "S1" for e in hooks(result, "arp"))


@pytest.mark.parametrize("role", ["send", "receive"])
def test_ppp_is_used_for_control_and_data_and_protocol_drop_blocks_routes(role):
    project = load("campus")
    expected = run(project)
    choose(project, "ppp", role)
    result = run(project)
    assert result["metrics"] == expected["metrics"]
    calls = hooks(result, "ppp", role)
    assert any(e["traceId"].startswith("control-") for e in calls)
    assert any(e["traceId"].startswith("packet-") for e in calls)
    project["protocols"]["programs"][0]["source"] = (
        policy("on_encode", "action='drop', raw=None") if role == "send"
        else policy("on_decode", "action='drop', payload=None"))
    blocked = run(project)
    assert not events(blocked, "RIP_RX")
    assert blocked["metrics"]["delivered"] == 0


@pytest.mark.parametrize("protocol", ["ethernet", "ppp"])
def test_bad_frame_is_a_program_error_and_cannot_fall_back(protocol):
    project = load("campus" if protocol == "ppp" else "two-host")
    choose(project, protocol, "send", policy("on_encode", "action='send', raw=b'broken'"))
    with pytest.raises(WorkerError) as caught:
        run(project)
    problem = caught.value.payload
    assert problem["code"] == "BAD_DECISION" and problem["programId"] == f"lab-{protocol}-send"
    assert problem["path"] == "/protocols/programs/0/source" and problem["line"] == 2


@pytest.mark.parametrize("role", ["send", "receive"])
def test_udp_carries_both_business_and_rip_but_policy_can_drop_just_business(role):
    project = load("campus")
    original = run(project)
    choose(project, "udp", role)
    normal = run(project)
    assert normal["metrics"] == original["metrics"]
    assert {e["nodeId"] for e in hooks(normal, "udp", role)} == {
        "R1", "R2", "R3", "R4", "PC-A" if role == "send" else "PC-B"}
    source = project["protocols"]["programs"][0]
    if role == "send":
        source["source"] = source["source"].replace(
            "        header =", "        if dst_port == 9000:\n"
            "            return dict(action='drop', raw=None, reason='业务暂停')\n        header =")
    else:
        source["source"] = source["source"].replace("if size == len(raw)", "if dport != 9000 and size == len(raw)")
    blocked = run(project)
    assert blocked["metrics"]["delivered"] == 0
    assert len(events(blocked, "RIP_RX")) == len(events(original, "RIP_RX"))
    assert any(e["data"]["reason"] == f"udp_{role}_drop" for e in events(blocked, "DROP"))


def test_rip_send_controls_actual_advertised_metric_and_can_be_silenced():
    project = load("campus")
    baseline = run(project)
    choose(project, "rip", "send")
    standard = run(project)
    assert standard["metrics"] == baseline["metrics"]
    assert all(e["portId"] for e in hooks(standard, "rip", "send"))
    program = project["protocols"]["programs"][0]
    program["source"] = program["source"].replace('else route["metric"]', "else 16")
    changed = run(project)
    assert events(changed, "RIP_RX") and changed["metrics"]["delivered"] == 0
    assert all(row["advertised"] == 16 for e in events(changed, "RIP_RX") for row in e["data"]["entries"])
    program["source"] = policy("on_advertise", "action='skip', entries=[]")
    silent = run(project)
    assert hooks(silent, "rip") and not events(silent, "RIP_TX") and not events(silent, "RIP_RX")
    assert silent["metrics"]["delivered"] == 0
    assert not any(e["data"]["medium"] == "ppp" for e in events(silent, "TX"))


@pytest.mark.parametrize("protocol,role,callback,invalid", [
    ("udp", "send", "on_encode", "action='send', raw=b'bad'"),
    ("udp", "receive", "on_decode", "action='accept', src_port=1, dst_port=2, payload=b''"),
    ("rip", "send", "on_advertise", "action='advertise', entries=[dict(prefix='10.9.9.0/24', metric=1)]"),
    ("ethernet", "receive", "on_decode", "action='accept', src='02:00:00:00:00:01', "
                                         "dst='02:00:00:00:00:02', ether_type=2048, payload=b''"),
    ("ppp", "receive", "on_decode", "action='accept', payload=b'bad'"),
])
def test_semantically_invalid_values_are_rejected(protocol, role, callback, invalid):
    project = load("campus")
    choose(project, protocol, role, policy(callback, invalid))
    with pytest.raises(WorkerError) as exc:
        run(project)
    assert exc.value.payload["code"] == "BAD_DECISION"
    assert exc.value.payload["programId"] == f"lab-{protocol}-{role}"
