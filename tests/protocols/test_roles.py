"""M03–M10. Execute reviewed Python through the same dispatch as an integrated run."""
from copy import deepcopy
import json
from pathlib import Path

import pytest

pytest.importorskip("netsim.runner")

from netsim.api import Registry, protocol_catalog
from netsim.hardware import CONTRACTS
from netsim.report import report
from netsim.runner.programs import WorkerError, load_programs
from netsim.runner.provider import StackProvider
from netsim.runner.roles import trial
from netsim.wire import validate_library, validate_message, validate_project
from protocols import register_devices, wire
from scenarios.build import programmable, standard_library
from tests.protocols import recheck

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


def test_declared_roles_cover_the_catalog_without_binding_to_a_topology():
    registry = Registry()
    register_devices(registry, None)
    roles = {(p, r) for p, items in protocol_catalog()["protocols"].items() for r in items}
    standard = {(p, r) for p, items in standard_library()["roles"].items() for r in items}
    assert len(standard) == 16 and standard <= roles
    assert all(registry.supports(*key) for key in standard)
    if hasattr(registry, "support_dns"):
        assert all(registry.supports("dns", role) for role in ("initiator", "responder"))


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


def with_ip(project):
    for role in ("send", "forward", "receive"):
        choose(project, "ipv4", role)


@pytest.mark.parametrize("role,callback,effect", [
    ("send", "on_send", "packets=[]"),
    ("forward", "on_forward", "packets=[]"),
    ("receive", "on_receive", "payload=None"),
])
def test_each_ipv4_role_can_stop_the_next_service(role, callback, effect):
    project = load("direct")
    baseline = run(project)
    choose(project, "ipv4", role)
    assert run(project)["metrics"] == baseline["metrics"]
    project["protocols"]["programs"][0]["source"] = policy(callback, "action='drop', " + effect)
    result = run(project)
    assert result["metrics"]["packets"][0]["reason"] == f"ipv4_{role}_drop"
    assert not events(result, "DELIVER")
    if role == "send":
        assert not events(result, "TX")
    if role == "forward":
        assert not events(result, "FORWARD") and not events(result, "ICMP")
    assert hooks(result, "ipv4", role)[0]["data"]["action"] == "drop"


@pytest.mark.parametrize("role,phase", [("send", []), ("receive", ["generated"])])
def test_ttl_errors_can_be_suppressed_at_source_or_ignored_at_receiver(role, phase):
    project = load("direct")
    project["flows"][0]["ttl"] = 1
    normal = run(project)
    with_ip(project)
    choose(project, "icmp", role)
    result = run(project)
    assert result["metrics"] == normal["metrics"]
    assert [e["data"]["phase"] for e in events(result, "ICMP")] == ["generated", "received"]
    assert hooks(result, "ipv4", "forward")[0]["data"]["action"] == "ttl_exceeded"
    assert [e["nodeId"] for e in hooks(result, "ipv4", "send")] == ["PC-A", "R1"]
    assert hooks(result, "ipv4", "receive")[0]["nodeId"] == "PC-A"
    source = (policy("on_error", "action='drop', raw=None") if role == "send"
              else policy("on_receive", "action='ignore'"))
    project["protocols"]["programs"][-1]["source"] = source
    result = run(project)
    assert [e["data"]["phase"] for e in events(result, "ICMP")] == phase
    assert result["metrics"]["packets"][0]["reason"] == "ttl_expired"


@pytest.mark.parametrize("origin,role", [("PC-A", "send"), ("R1", "forward")])
def test_custom_fragment_order_is_sent_and_receiver_only_delivers_when_complete(origin, role):
    project = load("direct")
    with_ip(project)
    choose(project, "ethernet", "send")
    choose(project, "ethernet", "receive")
    # Smaller fragments than the hardware limit, sent from last to first.
    code = next(p for p in project["protocols"]["programs"] if p["id"] == f"lab-ipv4-{role}")
    code["source"] = code["source"].replace("if len(payload) + 20 <= mtu:",
        "mtu = min(mtu, 620)\n    if len(payload) + 20 <= mtu:").replace(
        "packets=packets,", "packets=packets[::-1],")
    result = run(project)
    assert result["metrics"]["delivered"] == 1
    split, = events(result, "SPLIT")
    assert split["nodeId"] == origin and split["data"]["mtu"] == 1500
    assert [h["offset"] for h in split["data"]["headersOut"]] == [150, 75, 0]
    assert [e["data"]["action"] for e in hooks(result, "ipv4", "receive")] == ["wait", "wait", "deliver"]
    assert events(result, "REASSEMBLED")[0]["data"]["ranges"] == [[0, 600], [600, 1200], [1200, 1480]]
    port = "lan2" if role == "forward" else "eth0"
    project["settings"]["dropOnce"] = dict(flowId="data", ordinal=1, fragmentIndex=2,
                                           nodeId=origin, portId=port)
    missing = run(project)
    assert missing["metrics"]["packets"][0]["reason"] == "reassembly_timeout"
    assert not events(missing, "DELIVER") and not events(missing, "REASSEMBLED")
    assert all(e["data"]["action"] == "wait" for e in hooks(missing, "ipv4", "receive"))


def test_custom_ipv4_df_and_icmp_path():
    project = load("direct")
    project["flows"][0]["df"] = True
    port = next(p for n in project["nodes"] if n["id"] == "R1"
                for p in n["ports"] if p["id"] == "lan2")
    port["mtu"] = 620
    baseline = run(project)
    with_ip(project)
    for role in ("send", "receive"):
        choose(project, "icmp", role)
    result = run(project)
    assert result["metrics"] == baseline["metrics"]
    assert hooks(result, "ipv4", "forward")[0]["data"]["action"] == "need_fragment"
    assert events(result, "ICMP")[-1]["data"] == dict(type=3, code=4, mtu=620, phase="received")
    assert [e["data"]["action"] for e in hooks(result, "icmp")] == ["send", "accept"]


@pytest.mark.parametrize("role,method,fields", [
    ("send", "on_send", "action='send', packets=[bytes(20)]"),
    ("forward", "on_forward", "action='ttl_exceeded', packets=[]"),
    ("receive", "on_receive", "action='deliver', payload=b'bad'"),
])
def test_bad_ip_bytes_ttl_or_premature_delivery_are_rejected(role, method, fields):
    project = load("direct")
    next(p for n in project["nodes"] if n["id"] == "R1"
         for p in n["ports"] if p["id"] == "lan2")["mtu"] = 620
    choose(project, "ipv4", role, policy(method, fields))
    with pytest.raises(WorkerError) as exc:
        run(project)
    assert exc.value.payload["code"] == "BAD_DECISION"


@pytest.mark.parametrize("role,method,fields", [
    ("send", "on_error", "action='send', raw=bytes(36)"),
    ("receive", "on_receive", "action='deliver'"),
])
def test_bad_icmp_program_is_located(role, method, fields):
    project = load("direct")
    project["flows"][0]["ttl"] = 1
    choose(project, "icmp", role, policy(method, fields))
    with pytest.raises(WorkerError) as exc:
        run(project)
    assert exc.value.payload["code"] == "BAD_DECISION"
    assert exc.value.payload["programId"] == f"lab-icmp-{role}"


def test_portable_programs_are_reproducible_and_need_no_device_binding():
    library = standard_library()
    validate_library(library)
    assert library == json.loads((ROOT / "scenarios/standard.library.json").read_bytes())
    example = load("programmable")
    assert example == programmable() and example["protocols"] == library
    assert "programs" not in example and all("bindings" not in n for n in example["nodes"])
    assert set(library) == {"format", "version", "programs", "roles"}
    assert sum(map(len, library["roles"].values())) == 16


VECTORS = json.loads((EXAMPLES / "callback-cases.json").read_bytes())["cases"]
# Derive coverage from the portable library. Independent lessons bring their own programs.
STANDARD_ROLES = standard_library()["roles"]
STANDARD_VECTORS = [v for v in VECTORS
                    if v["case"]["role"] in STANDARD_ROLES.get(v["case"]["protocol"], {})]


def test_standalone_cases_cover_each_standard_callback_once():
    catalog = protocol_catalog()["protocols"]
    expected = {(p, r, h["callback"]) for p, roles in STANDARD_ROLES.items()
                for r in roles for h in catalog[p][r]}
    actual = {(c["protocol"], c["role"], c["callback"]) for c in
              (v["case"] for v in STANDARD_VECTORS)}
    assert len(STANDARD_VECTORS) == len(expected) == 17
    assert actual == expected


@pytest.mark.parametrize("vector", STANDARD_VECTORS,
                         ids=lambda v: v["case"]["protocol"] + "-" + v["case"]["callback"])
def test_portable_template_against_real_standalone_callback_case(vector):
    request = dict(protocols=standard_library(), case=vector["case"], trusted=True)
    validate_message(dict(v=1, type="protocol.test", runId="reference", payload=request))
    response = trial(request)
    validate_message(dict(v=1, type="protocol.completed", runId="reference", payload=response))
    result = response["result"]
    assert result["reason"].strip()
    assert dict(result, reason=vector["result"]["reason"]) == vector["result"]


def test_programmable_scenario_runs_every_callback_and_preserves_default_wire_bytes():
    project = load("programmable")
    result = run(project)
    recheck.check("programmable", dict(type="run.completed", payload=result), None)
    recheck.alter("program-plain", project, None)
    default = run(project)
    assert result["metrics"] == default["metrics"]
    assert recheck.wire_history(result) == recheck.wire_history(default)
    assert not events(default, "PROTOCOL")
    assert run(load("programmable")) == result


@pytest.mark.parametrize("variant", ["program-missing", "program-quiet", "program-no-rip", "program-campus"])
def test_all_protocols_share_a_clock_and_stop_on_real_service_boundaries(variant):
    project = load("campus" if variant == "program-campus" else "programmable")
    recheck.alter(variant, project, None)
    result = run(project)
    recheck.check(variant, dict(type="run.completed", payload=result), None)
    if variant == "program-campus":
        control = run(load("campus"))
        assert result["metrics"] == control["metrics"]
        assert recheck.wire_history(result) == recheck.wire_history(control)
