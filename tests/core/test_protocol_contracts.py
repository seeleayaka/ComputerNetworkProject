"""Protocol contracts can be checked without creating a topology or a device."""
from copy import deepcopy
import json
from runpy import run_path
from types import SimpleNamespace

import pytest
from pydantic import TypeAdapter

from netsim.api import BadDecision, check_protocol, protocol_catalog
from netsim.api.protocols import callbacks
from netsim.hardware import CONTRACTS
from netsim.report import compare, report
from netsim.runner import probe_frames
from netsim.runner.roles import _decode, output, trial
from netsim.wire import WireError, validate_library, validate_project
from netsim.wire.__main__ import examples
from netsim.wire.events import Event, ProtocolDecision

FOLDER = CONTRACTS / "protocols"
VECTORS = json.loads((FOLDER / "callback-cases.json").read_bytes())["cases"]


def read(name="arp"):
    return json.loads((FOLDER / f"{name}.library.json").read_bytes())


def test_catalog_and_generated_samples_are_reproducible_and_do_not_require_hardware():
    catalog = protocol_catalog()
    assert catalog == json.loads((CONTRACTS / "protocol-catalog.json").read_bytes())
    assert set(catalog["protocols"]) == {"line", "ethernet", "ppp", "bridge", "arp", "ipv4",
                                         "rip", "icmp", "udp", "dns"}
    for path, content in examples():
        assert path.read_text("utf-8") == content
        data = json.loads(content)
        assert validate_library(data).model_dump(exclude_unset=True) == data
        assert not {"nodes", "links", "bindings", "flows"} & data.keys()
    catalog["protocols"].clear()
    assert len(protocol_catalog()["protocols"]) == 10
    quiet, standard = read("quiet"), read()
    quiet["roles"]["arp"]["responder"] = "arp-v1"
    assert quiet == standard


def test_repeated_rip_input_rechecks_types_and_invokes_program_each_time():
    class Program:
        calls = 0

        def on_entry(self, ingress, neighbor_ip, entry, current, now_ms):
            self.calls += 1
            return dict(action="install", metric=self.calls, reason="按次调整")

    class Address(str):
        pass

    fields = callbacks("rip", "receive")
    fields[0]["inputs"].clear()
    fields[0]["actions"].remove("install")
    assert callbacks("rip", "receive") == protocol_catalog()["protocols"]["rip"]["receive"]
    policy = Program()
    values = dict(ingress="ppp0", neighbor_ip="10.0.0.2", entry=dict(prefix="172.20.0.0/24", metric=1),
                  current=None, now_ms=30)
    results = [check_protocol(policy, "rip", "receive", "on_entry", **values) for _ in range(2)]
    assert [r["metric"] for r in results] == [1, 2]
    for bad in [dict(neighbor_ip=Address(values["neighbor_ip"])), dict(neighbor_ip=[]),
                dict(neighbor_ip="10.0.0.256"), dict(entry=dict(prefix=Address("172.20.0.0/24"), metric=1)),
                dict(entry=dict(prefix="172.20.0.1/24", metric=1)), dict(entry=dict(prefix=[], metric=1))]:
        with pytest.raises(ValueError):
            check_protocol(policy, "rip", "receive", "on_entry", **(values | bad))
    assert policy.calls == 2


def test_three_prefix_project_can_supply_its_rip_receiver_without_devices():
    project = json.loads((CONTRACTS / "experiments/three-prefix.project.json").read_bytes())
    validate_project(project)
    assert all(not node.get("bindings") for node in project["nodes"])
    library = project["protocols"]
    assert library["roles"] == {"rip": {"receive": "weighted"}}
    for network, metric in [(20, 15), (21, 9), (22, 6)]:
        route = dict(prefix=f"172.20.{network}.0/24", metric=1)
        inputs = dict(ingress="ppp12", neighbor_ip="10.0.12.2", entry=route, current=None, now_ms=9)
        case = dict(protocol="rip", role="receive", callback="on_entry", inputs=inputs)
        result = trial(dict(protocols=library, case=case))["result"]
        assert (result["action"], result["metric"]) == ("install", metric)
        route["metric"] = 16
        assert trial(dict(protocols=library, case=case))["result"]["action"] == "ignore"


def test_independent_arp_source_and_three_callbacks():
    normal = run_path(str(FOLDER / "arp.py"))["Program"]()
    silent = run_path(str(FOLDER / "arp-quiet.py"))["Program"]()
    local = "192.168.50.10"
    peer = "192.168.50.20"
    for target, action in [(local, "skip"), (peer, "request")]:
        assert check_protocol(normal, "arp", "initiator", "on_resolve", local_ip=local,
                              target_ip=target, now_ms=1)["action"] == action
    values = dict(local_ip=peer, sender_ip=local, sender_mac="02:00:00:00:00:01", now_ms=51)
    for instance, action in [(normal, "reply"), (silent, "ignore")]:
        assert check_protocol(instance, "arp", "responder", "on_request", **values)["action"] == action
    assert check_protocol(normal, "arp", "initiator", "on_reply", **values)["action"] == "accept"


def test_protocol_events_require_a_real_callback_and_a_matching_action():
    event = dict(protocol="arp", role="responder", callback="on_request", action="reply",
                 programId="answer", reason="应答", outputs={})
    ProtocolDecision.model_validate(event)
    for changed in (dict(action="accept"), dict(role="initiator"), dict(programId=None),
                    dict(outputs={"extra": 1}), dict(reason=" ")):
        with pytest.raises(ValueError):
            ProtocolDecision.model_validate({**event, **changed})
    del event["role"]
    with pytest.raises(ValueError):
        ProtocolDecision.model_validate(event)


@pytest.mark.parametrize("key,value", [
    ("nodeId", "H1"), ("type", "host"), ("portId", "eth0"), ("bindings", {}),
])
def test_source_cannot_require_an_entity(key, value):
    profile = read()
    profile["programs"][0][key] = value
    with pytest.raises(WireError):
        validate_library(profile)


def test_unknown_roles_wrong_protocol_and_duplicate_ids_are_rejected():
    profile = read()
    for roles in ({"arp": {"initiator": "nope"}}, {"rip": {"receive": "arp-v1"}},
                  {"arp": {"responder": None}}, {"arp": {}}, {"arp": {"initiator": "arp-v1", "host": "H1"}},
                  {"unknown": {}}, {"icmp": {"typo": "arp-v1"}}):
        with pytest.raises(WireError):
            validate_library(dict(profile, roles=roles))
    profile["programs"].append(deepcopy(profile["programs"][0]))
    with pytest.raises(WireError, match="重复"):
        validate_library(profile)


def test_draft_and_legacy_free_project_accept_nonexecuted_source_and_preserve_null():
    project = json.loads((FOLDER / "two-host.project.json").read_bytes())
    profile = read()
    profile["programs"][0]["source"] = "raise RuntimeError()"
    profile["roles"]["arp"]["responder"] = None
    project["protocols"] = profile
    assert validate_project(project).model_dump(exclude_unset=True) == project
    del profile["roles"]["arp"]["responder"]
    assert "responder" not in validate_library(profile).roles["arp"]


def test_every_hook_has_exactly_one_complete_reference_case():
    expected = {(p, r, hook["callback"]) for p, roles in protocol_catalog()["protocols"].items()
                for r, hooks in roles.items() for hook in hooks}
    keys = [(c["protocol"], c["role"], c["callback"]) for c in (v["case"] for v in VECTORS)]
    assert set(keys) == expected and len(keys) == len(expected)


def test_instrument_map_covers_all_callback_outputs_and_event_fields():
    book = json.loads((FOLDER / "instruments.json").read_bytes())
    fields = {name for roles in protocol_catalog()["protocols"].values()
              for hooks in roles.values() for hook in hooks for name in hook["outputs"]}
    assert set(book["callbackFields"]) == fields
    schema = TypeAdapter(Event).json_schema()
    types = schema["discriminator"]["mapping"]
    assert types.keys() == book["events"].keys()
    for kind, ref in types.items():
        event = schema["$defs"][ref.rsplit("/", 1)[1]]
        payload = schema["$defs"][event["properties"]["data"]["$ref"].rsplit("/", 1)[1]]
        assert set(book["events"][kind]["fields"]) == set(payload["properties"]) - {"patch"}
    assert book["units"]["offset"] == "8 B" and book["units"]["txMs"] == "ms"


@pytest.mark.parametrize("vector", VECTORS, ids=lambda v: v["case"]["protocol"] + "-" + v["case"]["callback"])
def test_valid_reference_output_and_read_only_inputs(vector):
    case = vector["case"]
    protocol, role, callback = case["protocol"], case["role"], case["callback"]
    args = _decode(case["inputs"])
    expected = _decode(vector["result"])
    if "packets" in expected:
        expected["packets"] = [bytes.fromhex(raw) for raw in expected["packets"]]

    def handler(*values):
        assert values[-1] == args["now_ms"]
        return expected

    actual = check_protocol(SimpleNamespace(**{callback: handler}), protocol, role, callback, **args)
    assert output(actual) == vector["result"] and actual is not expected


@pytest.mark.parametrize("protocol,role,field,invalid", [
    ("udp", "send", "src_ip", "192.168.1.999"),
    ("udp", "send", "dst_port", True),
    ("udp", "send", "src_port", 65536),
    ("ppp", "receive", "raw", "7e7e"),
    ("ethernet", "send", "dst", "not-a-mac"),
    ("icmp", "send", "code", -1),
    ("ipv4", "send", "mtu", 67),
    ("ipv4", "send", "header", {"ttl": 64}),
    ("ipv4", "receive", "pieces", [{"mf": True, "payload": b"12345678", "offset": 8192}]),
    ("rip", "send", "routes", [{"prefix": "10.0.0.0/24", "metric": 2,
                               "port": "wan1", "direct": False, "via": None}]),
])
def test_invalid_input_is_rejected_before_user_code(protocol, role, field, invalid):
    case = next(v["case"] for v in VECTORS if (v["case"]["protocol"], v["case"]["role"]) == (protocol, role))
    args = _decode(case["inputs"])
    assert field in args
    args[field] = invalid
    callback = case["callback"]
    program = SimpleNamespace(**{callback: lambda *values: pytest.fail("invalid input reached user code")})
    with pytest.raises(ValueError):
        check_protocol(program, protocol, role, callback, **args)


def test_byte_vectors_chain_udp_ipv4_ethernet_ppp_and_verify_checksums():
    hooks = {(v["case"]["protocol"], v["case"]["role"]): v for v in VECTORS}
    ip = hooks["ipv4", "send"]["result"]["packets"][0]
    udp = hooks["udp", "send"]["result"]["raw"]
    assert ip[40:] == udp == hooks["udp", "receive"]["case"]["inputs"]["raw"]
    assert hooks["ipv4", "receive"]["result"]["payload"] == udp
    assert probe_frames.read_datagram(bytes.fromhex(ip), "192.168.1.20") == ("192.168.1.10", 1, 46)
    for layer in ("ethernet", "ppp"):
        tx, rx = hooks[layer, "send"], hooks[layer, "receive"]
        assert tx["case"]["inputs"]["payload"] == rx["result"]["payload"] == ip
        assert tx["result"]["raw"] == rx["case"]["inputs"]["raw"]
    frame = bytes.fromhex(hooks["ethernet", "send"]["result"]["raw"])
    assert probe_frames.read_ethernet(frame).payload == bytes.fromhex(ip)
    forwarded = bytes.fromhex(hooks["ipv4", "forward"]["result"]["packets"][0])
    assert forwarded[8] == 63 and probe_frames._checksum(forwarded[:20]) == 0
    assert probe_frames._checksum(bytes.fromhex(hooks["icmp", "send"]["result"]["raw"])) == 0


def test_replays_match_their_library_and_the_documented_cursor():
    topology = json.loads((FOLDER / "two-host.project.json").read_bytes())
    normal, quiet = (json.loads((FOLDER / f"{key}.replay.json").read_bytes()) for key in ("arp", "quiet"))
    assert compare(normal, quiet)["firstSeq"] == 7
    for name, replay, delivered in [("arp", normal, 1), ("quiet", quiet, 0)]:
        p = dict(topology, protocols=read(name))
        assert report(replay, project=p)["metrics"]["delivered"] == delivered
        assert report(replay, project=p, seq=6)["metrics"]["pending"] == 1


EXTERNAL = [(v["case"]["protocol"], v["case"]["role"], v["case"]) for v in VECTORS
            if v["case"]["protocol"] + "." + v["case"]["role"] not in protocol_catalog()["coreRoles"]]


@pytest.mark.parametrize("protocol,role,case", EXTERNAL)
def test_additional_role_signatures_and_no_output_actions(protocol, role, case):
    spec = next(item for item in protocol_catalog()["protocols"][protocol][role]
                if item["callback"] == case["callback"])
    name = spec["callback"]
    ref = dict(action=spec["actions"][-1], reason="对照")
    ref.update({key: [] if key in ("entries", "packets") else None for key in spec["outputs"][1:-1]})
    inputs = _decode(case["inputs"])

    def handler(*values):
        assert values[-1] == inputs["now_ms"]
        return ref

    program = SimpleNamespace(**{name: handler})
    result = check_protocol(program, protocol, role, name, **inputs)
    assert result == ref and result is not ref
    ref["action"] = "invalid"
    with pytest.raises(BadDecision):
        check_protocol(program, protocol, role, name, **inputs)
    with pytest.raises(ValueError):
        check_protocol(program, protocol, role, name, **inputs, unexpected=3)


def test_rip_send_routes_are_read_only_and_output_is_detached():
    rows = [{"prefix": "192.168.10.0/24", "metric": 2}]

    def advertise(egress, neighbor_ip, routes, now_ms):
        with pytest.raises(TypeError):
            routes[0]["metric"] = 16
        return dict(action="advertise", entries=rows, reason="通告")

    args = dict(egress="wan1", neighbor_ip="224.0.0.9",
                routes=[dict(rows[0], port="wan2", via="10.0.0.1", direct=False)], now_ms=1)
    program = SimpleNamespace(on_advertise=advertise)
    result = check_protocol(program, "rip", "send", "on_advertise", **args)
    result["entries"][0]["metric"] = 99
    assert rows[0]["metric"] == 2
    rows[0]["metric"] = 17
    with pytest.raises(BadDecision):
        check_protocol(program, "rip", "send", "on_advertise", **args)
