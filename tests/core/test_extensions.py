"""Device-independent definitions, actual bytes and replay validation."""
from copy import deepcopy
from pathlib import Path
import json

import pytest

from netsim import study
from netsim.hardware.observe import verify_project
from netsim.runner.provider import StackProvider
from protocols import register_devices
from netsim.runner.programs import WorkerError, load_programs
from netsim.wire import WireError, validate_message, validate_project
from tests.core.test_custom_lan import cable, flow, host

BASE = Path(__file__).resolve().parents[2] / "protocols" / "extensions"


def template(key):
    item = json.loads((BASE / f"{key}.json").read_text("utf-8"))
    for p in item["programs"]:
        p["source"] = (BASE / (p["id"] + ".py")).read_text("utf-8")
    return item


def project(*keys, **traffic):
    plan = flow("East", "West")
    plan.update(ipBytes=None, traffic=dict(kind="extension", protocol=keys[0], values={},
                                         srcPort=40100, dstPort=6200, **traffic))
    return dict(format="python-lab", version=1, nodes=[host("East", 1), host("West", 2)],
                links=[cable("pair", "East", "eth", "West", "eth")], programs=[],
                extensions=[template(k) for k in keys], flows=[plan], actions=[],
                settings=dict(periodMs=2000, warmupMs=0, coldArp=True, captureInputs=True, captureBuiltins=True))


def run(p):
    validate_project(p)
    result = StackProvider("test-extensions", register_devices)(p, load_programs(p))
    validate_message(dict(v=1, type="run.completed", runId="extensions", payload=result))
    verify_project(p, result)
    return result


def test_compare_declared_inputs_with_observed_peer_readings():
    p = project("temperature")
    original = deepcopy(p)
    flow_id = p["flows"][0]["id"]
    variable = f"flow.{flow_id}.input.temp"
    metric = "reading.temperature-v1.celsius"
    catalog = study.catalog(dict(project=p))
    options = {v["id"]: v for v in catalog["variables"]}
    assert options[variable]["current"] == 234
    assert options[variable]["min"] == -32768
    assert "0.1 °C" in options[variable]["label"]
    assert f"flow.{flow_id}.input.version" not in options
    assert [m["id"] for m in catalog["metrics"] if m["id"].startswith("reading.")] == [metric]
    plan = dict(format="python-lab-study", version=1, name="温度",
                sweep=dict(variable=variable, values=[234, 0, -38]),
                rules=[dict(metric=metric, flowId=flow_id, nodeId="West", op="==", expected=[23.4, 0, -3.8]),
                       dict(metric=metric, nodeId="East", op="observe")])
    rows = study.plan(dict(project=p, study=plan))["rows"]
    for index, row in enumerate(rows):
        result = run(row["project"])
        msg = dict(v=1, type="run.completed", runId="compare", payload=result)
        verdict = study.evaluate(dict(project=p, study=plan, index=index, message=msg))
        assert verdict["status"] == "pass"
        reading, absent = verdict["results"]
        assert reading["actual"] == [23.4, 0, -3.8][index] and reading["unit"] == "°C"
        event = result["events"][reading["seq"] - 1]
        assert event["nodeId"] == "West" and event["data"]["observations"]["celsius"] == reading["actual"]
        assert absent["status"] == "missing" and absent["seq"] is None and absent["actual"] is None
    assert p == original
    for field, value in [("version", 1), ("missing", 0), ("temp", -32769), ("temp.extra", 34)]:
        plan["sweep"] = dict(variable=f"flow.{flow_id}.input.{field}", values=[3, value])
        with pytest.raises(WireError):
            study.plan(dict(project=p, study=plan))
    plan["sweep"] = dict(variable=variable, values=[234, 0, -38])
    plan["rules"][0]["metric"] = "reading.temperature-v2.celsius"
    with pytest.raises(WireError):
        study.plan(dict(project=p, study=plan))
    p["nodes"][0]["extensionRoles"] = {"temperature": {"send": None}}
    assert not any(v["id"] == variable for v in study.catalog(dict(project=p))["variables"])


def calls(result, key=None):
    return [e["data"] for e in result["events"] if e["kind"] == "EXTENSION"
            and (not key or e["data"]["protocol"] == key)]


def test_temperature():
    p = project("temperature")
    r = run(p)
    send, receive = calls(r)
    assert send["outputs"]["hex"] == receive["inputs"]["hex"] == "54010700ea"
    assert receive["outputs"]["values"]["temp"] == 234
    assert receive["observations"] == {"celsius": 23.4}
    assert r["metrics"]["delivered"] == 1
    assert any(e["kind"] == "TX" and e["data"]["frameHex"][84:94] == "54010700ea" for e in r["events"])
    a, b = p["nodes"]
    a["extensionRoles"] = {"temperature": {"send": "temperature-v2"}}
    r = run(p)
    assert r["metrics"]["lost"] == 1
    assert calls(r)[-1]["note"] == "标识或版本不兼容"
    b["extensionRoles"] = {"temperature": {"receive": "temperature-v2"}}
    assert run(p)["metrics"]["delivered"] == 1
    b["extensionRoles"]["temperature"]["receive"] = None
    r = run(p)
    assert calls(r)[-1]["programId"] is None and r["metrics"]["lost"] == 1


def paired(*keys, **overrides):
    from netsim.runner.extensions import trial
    body = dict(protocol=keys[0], extensions=[template(k) for k in keys], values={}, body="",
                srcPort=41001, dstPort=8080, trusted=True)
    body.update(overrides)
    validate_message(dict(v=1, type="extension.test", runId="pair", payload=body))
    out = trial(body)
    validate_message(dict(v=1, type="extension.completed", runId="pair", payload=out))
    return out["steps"]


def test_independent_pair_and_redacted_capture():
    first, second = paired("temperature", values=dict(temp=-15))
    assert first["data"]["outputs"]["hex"] == "540107fff1"
    assert second["data"]["outputs"]["values"]["temp"] == -15 and second["tMs"] == 1
    p = project("temperature")
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    for row in calls(run(p)):
        assert "inputs" not in row and "outputs" not in row


@pytest.mark.parametrize(("layer", "lower", "number"), [
    ("application", "udp", None), ("transport", "ipv4", 253),
    ("network", "ethernet", 0x88b5), ("link", "wire", None), ("physical", "wire", None),
])
def test_custom_layers(layer, lower, number):
    p = project("custom", body="0001")
    item, = p["extensions"]
    item.update(layer=layer, lower=lower, number=number, id="student", name="湿度上报")
    code = item["programs"][0]
    code["source"] = code["source"].replace('"fields": [', '"fields": ['
        '{"key":"room","name":"房间","type":"text","initial":"东楼"},')
    p["flows"][0]["traffic"].update(protocol="student", values=dict(value=36))
    r = run(p)
    assert r["metrics"]["delivered"] == 1
    send, receive = calls(r)
    assert receive["outputs"] == dict(values=dict(value=36, room="东楼"), hex="0001")
    assert receive["inputs"]["hex"] == send["outputs"]["hex"]


def test_edited_code_errors_are_local():
    p = project("temperature")
    code = p["extensions"][0]["programs"][0]
    for expr, err in [('return dict(action="down", raw="text")', "BAD_DECISION"),
                      ('raise ValueError("private")', "PROGRAM_RUNTIME"), ("if", "PROGRAM_SYNTAX")]:
        code["source"] = "class Program:\n    def on_send(self, fields, payload, meta):\n        " + expr
        validate_project(p)
        from netsim.runner.programs import program_failure
        with pytest.raises((WorkerError, ValueError)) as caught:
            run(p)
        e = caught.value
        issue = (e if isinstance(e, WorkerError) else program_failure(e)).payload
        assert issue["code"] == err and issue["line"]
        assert issue["path"] == "/extensions/0/programs/0/source" and "private" not in issue["message"]


def test_earlier_layers_and_version_guards():
    p = project("temperature", "custom")
    a, b = p["extensions"]
    a["lower"] = b["id"]
    with pytest.raises(WireError, match="低于"):
        validate_project(p)
    b.update(layer="transport", lower="ipv4", number=253)
    assert run(p)["metrics"]["delivered"] == 1
    p["nodes"][1]["extensionRoles"] = {"temperature": {"receive": "custom-v1"}}
    with pytest.raises(WireError, match="该协议"):
        validate_project(p)


@pytest.mark.parametrize("fault", [None, "first_data", "first_ack"])
def test_tcp(fault):
    r = run(project("tcp", **({"fault": fault} if fault else {})))
    rows = calls(r)
    sent = [a for a in rows if a["action"] == "down"]
    flags = [a["outputs"]["values"]["flags"] for a in sent]
    assert flags[:3] == ["SYN", "SYN ACK", "ACK"]
    assert flags[-4:] == ["FIN ACK", "ACK", "FIN ACK", "ACK"]
    assert [a["outputs"]["hex"] for a in rows if a["action"] == "up"] == [b"NetLab".hex()]
    assert r["metrics"]["delivered"] == 1
    assert sum(a["outputs"]["values"].get("state") == "CLOSED" for a in rows) == 2
    segments = [a for a in sent if a["outputs"]["values"]["size"]]
    assert len(segments) == (2 if fault else 1)
    if fault:
        assert segments[0]["outputs"]["hex"] == segments[1]["outputs"]["hex"]
        assert segments[1]["outputs"]["values"]["retry"] == 1
        dropped = [e for e in r["events"] if e["kind"] == "WIRE_DROP"]
        assert [e["data"]["reason"] for e in dropped] == ["tcp_" + fault]
    from netsim.wire.packets import checksum
    for e in (e for e in r["events"] if e["kind"] == "TX"):
        frame = bytes.fromhex(e["data"]["frameHex"])
        if frame[12:14] != b"\x08\x00":
            continue
        assert frame[23] == 6
        seg = frame[34:14 + int.from_bytes(frame[16:18])]
        assert checksum(frame[26:34] + b"\0\x06" + len(seg).to_bytes(2) + seg) == 0
        assert any(a["outputs"]["hex"] == seg.hex() for a in sent)


@pytest.mark.parametrize(("method", "path", "status", "text"), [
    ("GET", "/", 200, "欢迎使用 NetLab"), ("GET", "/missing", 404, "没有这个资源"),
    ("POST", "/echo", 200, "测试一二三"),
])
def test_http(method, path, status, text):
    p = project("http", "tcp", fault="first_data")
    p["flows"][0]["traffic"].update(dstPort=80, values=dict(method=method, path=path, content="测试一二三"))
    r = run(p)
    request, parsed, reply, answer = calls(r, "http")
    assert r["metrics"]["delivered"] == 1
    assert request["outputs"]["hex"] == parsed["inputs"]["hex"]
    assert reply["outputs"]["hex"] == answer["inputs"]["hex"]
    assert answer["outputs"]["values"]["status"] == status
    assert bytes.fromhex(answer["outputs"]["hex"]).decode() == text
    assert any(a["note"] == "超时重传" for a in calls(r, "tcp"))
    assert sum(a["outputs"]["values"].get("state") == "CLOSED" for a in calls(r, "tcp")) == 2


def test_mail_persist_only_in_one_run_and_mailbox():
    content = "第一行\n.\n..第三行"
    p = project("mail", "tcp")
    msg = p["flows"][0]
    msg["traffic"].update(dstPort=25, values=dict(content=content))
    get = json.loads(json.dumps(msg))
    get.update(id="read", startMs=1500)
    get["traffic"].update(dstPort=110, srcPort=40001, values={})
    p["flows"].append(get)
    r = run(p)
    assert r["metrics"]["delivered"] == 2
    stored, read = [a for a in calls(r, "mail") if a["note"] in ("邮件已入箱", "客户端收到邮件")]
    assert stored["outputs"]["values"]["content"] == read["outputs"]["values"]["content"] == content
    get["traffic"]["values"]["recipient"] = "other@lab.example"
    assert run(p)["metrics"]["delivered"] == 1
    get["traffic"]["values"] = {}
    p["flows"] = [get]
    result = run(p)
    assert result["metrics"]["lost"] == 1
    assert any(a["note"] == "邮箱为空" for a in calls(result, "mail"))


@pytest.mark.parametrize("fragment, expected", [
    (1, ["injected"]),
    (2, ["tcp_first_data", "injected"]),
])
def test_fragment_and_tcp_loss_are_consumed_even_when_they_hit_one_frame(fragment, expected):
    p = project("tcp", fault="first_data", body="ab" * 117)
    p["nodes"][0]["ports"][0]["mtu"] = 90
    p["settings"]["dropOnce"] = dict(flowId=p["flows"][0]["id"], ordinal=1,
                                      fragmentIndex=fragment, nodeId="East", portId="eth")
    r = run(p)
    assert r["metrics"]["delivered"] == 1
    assert [e["data"]["reason"] for e in r["events"] if e["kind"] == "WIRE_DROP"] == expected
    assert not r["warnings"]
    # The TCP check must not allow an unconfigured fragment drop to pass.
    p["settings"].pop("dropOnce")
    with pytest.raises(WireError):
        verify_project(p, r)


def test_http_over_router_with_disabled_ip_and_real_fragments():
    p = project("http", "tcp")
    direct = json.loads(Path("scenarios/direct.project.json").read_text("utf-8"))
    p.update(nodes=direct["nodes"], links=direct["links"], programs=direct["programs"])
    p["flows"][0].update(source="PC-A", target="PC-B")
    p["flows"][0]["traffic"].update(dstPort=80, values=dict(method="POST", path="/echo", content="A" * 500))
    router = next(n for n in p["nodes"] if n["type"] == "router")
    for port in router["ports"]:
        port["mtu"] = 180
    r = run(p)
    assert r["metrics"]["fragments"] >= 6
    assert r["metrics"]["packets"][0]["path"] == ["PC-A", "S1", "R1", "S2", "PC-B"]
    assert calls(r, "http")[-1]["outputs"]["values"]["content"] == "A" * 500
    from netsim.report import report
    summary = report(dict(v=1, type="run.completed", runId="web", payload=r), project=p)
    assert [(a["direction"], a["protocol"], a["unseenRanges"]) for a in summary["fragmentRx"]] == [
        ("request", 6, []), ("reply", 6, [])]
    assert [a["payloadBytes"] for a in summary["fragmentRx"]] == [
        e["data"]["payloadBytes"] for e in r["events"] if e["kind"] == "REASSEMBLED"]
    src = next(n for n in p["nodes"] if n["id"] == "PC-A")
    src.update(protocolRoles={"ipv4": {"send": None}})
    r = run(p)
    assert r["metrics"]["lost"] == 1
    assert [x["note"] for x in calls(r, "http")] == ["发出请求"]


def trunk():
    from tests.core.test_custom_lan import switch
    from scenarios.build import program
    p = project("temperature", "vlan")
    p["programs"] = [program("bridge", "bridge")]
    for name, x in (("Left", 120), ("Right", 340)):
        s = switch(name, x, "bridge-v1", "user", "trunk")
        s["vlan"] = dict(protocol="vlan", ports={
            "user": dict(mode="access", vlans=[10]), "trunk": dict(mode="trunk", vlans=[10, 20])})
        p["nodes"].append(s)
    p["links"] = [cable("a", "East", "eth", "Left", "user"),
                  cable("b", "Left", "trunk", "Right", "trunk"),
                  cable("c", "Right", "user", "West", "eth")]
    return p


def test_vlan_trunk_isolation_evidence_and_max_size():
    from zlib import crc32
    from scenarios.build import standard_library
    p = trunk()
    r = run(p)
    assert r["metrics"]["delivered"] == 1
    assert calls(r, "vlan")
    assert any(e["kind"] == "SWITCH" and e["data"]["vlan"] == 10 and
               e["data"]["patch"][0]["value"][0]["vlan"] == 10 for e in r["events"])
    for e in r["events"]:
        if e["kind"] == "TX":
            raw = bytes.fromhex(e["data"]["frameHex"])
            assert (raw[12:16] == b"\x81\x00\x00\x0a") == (e["data"]["linkId"] == "b")
            assert crc32(raw[:-4]) == int.from_bytes(raw[-4:], "little")
    right = p["nodes"][-1]["vlan"]["ports"]
    right["user"]["vlans"] = [20]
    r = run(p)
    assert r["metrics"]["lost"] == 1
    assert not any(e["kind"] == "TX" and e["data"]["linkId"] == "c" for e in r["events"])
    right["user"]["vlans"] = [10]
    right["trunk"]["vlans"] = [20]
    r = run(p)
    assert any(a["action"] == "drop" for a in calls(r, "vlan"))
    right["trunk"]["vlans"] = [10]
    p["flows"] = [dict(flow("East", "West"), ipBytes=1500)]
    for use_standard in (False, True):
        if use_standard:
            p["protocols"] = standard_library()
            p["programs"] = []
            for n in p["nodes"]:
                n["bindings"] = {}
        r = run(p)
        assert r["metrics"]["delivered"] == 1
        assert max(e["data"]["frameBytes"] for e in r["events"] if e["kind"] == "TX") == 1522


def test_readings_are_declared_by_the_version_in_both_paths():
    from netsim.runner.chain import chain
    from tests.core.test_protocol_chain import marker
    from scenarios.build import standard_library

    p = project("temperature")
    p["protocols"] = standard_library()
    udp = next(v for v in p["protocols"]["programs"] if v["protocol"] == "udp")
    declaration = 'INTERFACE = {"signals":[{"key":"amount","name":"用户字节","unit":"B"}]}\n'
    lines = udp["source"].splitlines(keepends=True)
    at = next(i for i, line in enumerate(lines) if "def on_encode" in line)
    lines.insert(at + 1, "        observe(amount=len(payload))\n")
    udp["source"] = declaration + "".join(lines)
    r = run(p)
    samples = [e for e in r["events"] if "observations" in e["data"] and e["kind"] == "PROTOCOL"]
    assert len(samples) == 1 and samples[0]["data"]["observations"] == {"amount": 5}
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    assert all("observations" not in e["data"] for e in run(p)["events"])

    data = marker()
    prog = data["protocols"]["programs"][-1]
    prog["source"] = declaration + prog["source"].replace("if payload ==", "observe(amount=len(payload))\n        if payload ==")
    result = chain(dict(experiment=data, trusted=True))
    validate_message(dict(v=1, type="protocol.chain.completed", runId="test", payload=result))
    assert result["steps"][0]["observations"] == {"amount": 2}
    assert "observations" not in result["steps"][1]


def test_project_rejects_swapped_extension_and_bad_samples():
    from copy import deepcopy
    p = project("temperature")
    valid = run(p)
    for key, value in [
        ("observations", {"not_declared": 1}), ("observations", {"celsius": "23.4"}),
        ("inputs", {"values": {}, "hex": "ff"}), ("programId", "temperature-v2"),
        ("layer", "physical"), ("name", "另一个协议"),
        ("outputs", {"values": {"temp": 99000}, "hex": ""}),
    ]:
        r = deepcopy(valid)
        calls(r)[-1][key] = value
        with pytest.raises(WireError):
            verify_project(p, r)
    r = deepcopy(valid)
    next(e for e in r["events"] if e["kind"] == "DELIVER")["parentSeq"] = 1
    with pytest.raises(WireError, match="协议输出"):
        validate_message(dict(v=1, type="run.completed", runId="delivery", payload=r))
    p = project("tcp", fault="first_ack")
    r = run(p)
    next(e for e in r["events"] if e["kind"] == "WIRE_DROP")["data"]["reason"] = "tcp_first_data"
    with pytest.raises(WireError, match="TCP"):
        verify_project(p, r)


def test_program_definitions_do_not_run_during_check(tmp_path):
    flag = tmp_path / "must-not-exist"
    p = project("custom")
    program = p["extensions"][0]["programs"][0]
    program["source"] = 'INTERFACE = {"fields":[]}\n' + f'open({str(flag)!r}, "w").close()\n'
    validate_project(p)
    assert not flag.exists()
    invalid = [
        '{"fields":[{"key":"x","name":"量","type":"u8","initial":-1}]}',
        '{"signals":[{"key":"z","name":"高度"},{"key":"z","name":"长度"}]}',
        '{"ports":[{"name":"接入","port":21,"nextPort":22}]}',
        '{"signals":[],"signals":[]}', 'dict()', '{"signals":[]} or {}',
    ]
    for value in invalid:
        program["source"] = 'INTERFACE = ' + value
        with pytest.raises(WireError):
            validate_project(p)
