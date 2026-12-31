"""Native service boundaries, causal faults and reproducible port experiments."""
from copy import deepcopy

import pytest

from netsim.hardware.observe import verify_project
from netsim.service.app import sample
from netsim.wire import WireError, validate_message, validate_project
from tests.core.test_custom_lan import FLOOD, cable, host, port, switch
from tests.core.test_extensions import run


def frame(name, t, src, dst, **kwargs):
    return dict(id=name, nodeId=src, portId="eth", startMs=t, count=1, intervalMs=100,
                body=dict(kind="ethernet", dst=mac(dst), etherType=0x88B5, payload="ab" * 46), **kwargs)


def mac(name):
    return f"02:00:00:00:00:{'ABC'.index(name) + 1:02x}"


def lab():
    learning, = sample("lan3.project.json")["programs"]
    nodes = [dict(host(n, i + 1), ports=[dict(port("eth"), mac=mac(n))]) for i, n in enumerate("ABC")]
    nodes.append(switch("S1", 225, learning["id"], "p1", "p2", "p3"))
    return dict(format="python-lab", version=1, nodes=nodes,
                links=[cable(f"L{n}", n, "eth", "S1", f"p{i + 1}", delay=1) for i, n in enumerate("ABC")],
                programs=[learning], flows=[], actions=[],
                settings=dict(periodMs=2000, warmupMs=0, coldArp=True, captureInputs=True, captureBuiltins=True),
                lab=dict(layer="link", enabled=["ethernet", "bridge"], endMs=1000, inputs=[
                    frame("first", 100, "A", "B"), frame("second", 200, "B", "A"),
                    frame("third", 300, "A", "B")]))


def rows(result, kind):
    return [e for e in result["events"] if e["kind"] == kind]


def test_switch_without_network_stack_or_dummy_traffic():
    p = lab()
    original = deepcopy(p)
    r = run(p)
    assert p == original and run(p) == r
    assert r["endMs"] == 1000 and r["metrics"]["sent"] == 0
    assert all(not f["ip"] for n in r["initial"]["nodes"].values() for f in n["ports"].values())
    assert {e["data"]["protocol"] for e in rows(r, "PROTOCOL")} == {"ethernet"}
    assert [e["data"]["outputs"] for e in rows(r, "SWITCH")] == [["p2", "p3"], ["p1"], ["p2"]]
    assert [e["nodeId"] for e in rows(r, "LAB_OUTPUT")] == ["B", "A", "B"]
    assert [e["tMs"] for e in rows(r, "LAB_OUTPUT")] == [104, 204, 304]
    assert [e["data"]["reason"] for e in rows(r, "DROP")] == ["mac_filter"]
    assert all(e["data"]["frameBytes"] == 64 for e in rows(r, "TX"))
    assert all(e["data"]["payload"] == "ab" * 46 for e in rows(r, "LAB_OUTPUT"))
    p["programs"].append(FLOOD)
    p["nodes"][-1]["bindings"]["bridge"] = "flood"
    assert [e["data"]["outputs"] for e in rows(run(p), "SWITCH")] == [
        ["p2", "p3"], ["p1", "p3"], ["p2", "p3"]]


@pytest.mark.parametrize("conditional", [False, True])
def test_link_failure_flushes_then_relearns(conditional):
    p = lab()
    p["lab"]["inputs"] += [frame("broken", 500, "A", "B"), frame("restored", 800, "B", "A")]
    p["actions"] = [dict(linkId="LB", tMs=400, up=False), dict(linkId="LB", tMs=700, up=True)]
    if conditional:
        p["actions"][0].update(when=dict(event="learn", nodeId="S1", mac=mac("B"), nth=1), tMs=150)
    r = run(p)
    assert [e["tMs"] for e in rows(r, "LINK")] == [352 if conditional else 400, 700]
    assert [e["data"]["inputId"] for e in rows(r, "LAB_OUTPUT")] == ["first", "second", "third", "restored"]
    cleared, = [e for e in rows(r, "DROP") if e["data"]["reason"] == "fdb_link_down"]
    assert [f["mac"] for f in cleared["data"]["patch"][0]["value"]] == [mac("A")]
    assert len(rows(r, "SWITCH")[-1]["data"]["patch"][0]["value"]) == 2
    if conditional:
        trigger, = rows(r, "TRIGGER")
        assert trigger["parentSeq"] == rows(r, "SWITCH")[1]["seq"]
        assert rows(r, "LINK")[0]["parentSeq"] == trigger["seq"]


def test_optional_line_role_and_actual_bytes_without_reencoding():
    p = lab()
    p["lab"]["enabled"].append("line")
    r = run(p)
    assert len([e for e in rows(r, "PROTOCOL") if e["data"]["protocol"] == "line"]) == 14
    first = p["lab"]["inputs"][0]
    raw = rows(r, "TX")[0]["data"]["frameHex"]
    p["lab"]["inputs"] = [dict(first, body=dict(kind="raw", raw=raw[:-2] + f"{int(raw[-2:], 16) ^ 1:02x}"))]
    corrupted = run(p)
    assert not rows(corrupted, "SWITCH") and not rows(corrupted, "LAB_OUTPUT")
    assert "fcs" in rows(corrupted, "DROP")[0]["data"]["reason"]


def test_no_input_is_a_first_class_experiment():
    p = lab()
    p["lab"]["inputs"] = []
    p["actions"] = [dict(tMs=1, linkId="LA", up=False)]
    r = run(p)
    assert [e["kind"] for e in r["events"]] == ["LINK"]
    assert r["endMs"] == 1000


@pytest.mark.parametrize("levels", [None, "00ac", "33ff"])
def test_signals_stop_at_the_next_physical_port(levels):
    p = lab()
    p["lab"].update(layer="physical", enabled=["line"])
    body = dict(kind="bits", payload="00ac")
    if levels:
        body["levels"] = levels
    p["lab"]["inputs"] = [dict(p["lab"]["inputs"][0], body=body)]
    p["nodes"][-1]["bindings"].clear()
    r = run(p)
    assert [e["data"]["role"] for e in rows(r, "PROTOCOL")] == (["receive"] if levels else ["send", "receive"])
    assert not rows(r, "SWITCH")
    if levels == "33ff":
        assert rows(r, "DROP")[0]["data"]["reason"] == "line_decode_mismatch"
    else:
        assert rows(r, "LAB_OUTPUT")[0]["nodeId"] == "S1"


def network(arp=True, icmp=True):
    p = sample("direct.project.json")
    p["settings"].update(captureInputs=True, captureBuiltins=True)
    enabled = ["ipv4", "bridge", "ethernet"] + ["arp"] * arp + ["icmp"] * icmp
    p["lab"] = dict(layer="network", enabled=enabled, goal="ipv4", inputs=[], endMs=3000)
    p["flows"][0]["traffic"] = dict(kind="ipv4", protocol=253, payload="ce" * 1480)
    return p


@pytest.mark.parametrize("ttl", [1, 2, 64])
@pytest.mark.parametrize("arp", [False, True])
def test_network_native_input_without_udp(ttl, arp):
    p = network(arp=arp)
    p["flows"][0]["ttl"] = ttl
    r = run(p)
    protocols = {e["data"]["protocol"] for e in rows(r, "PROTOCOL")}
    assert not protocols & {"line", "udp", "dns", "rip"}
    assert ("arp" in protocols) == arp
    assert bool(rows(r, "HANDOFF")) != arp
    assert bool(rows(r, "ICMP")) == (ttl == 1)
    assert r["metrics"]["delivered"] == int(ttl > 1)
    if ttl > 1:
        assert rows(r, "FORWARD")[0]["data"]["headersOut"][0]["ttl"] == ttl - 1
    assert all(e["data"]["headerIn"]["protocol"] == 253 for e in rows(r, "FORWARD"))


def test_no_icmp_no_implicit_reply():
    p = network(icmp=False)
    p["flows"][0]["ttl"] = 1
    r = run(p)
    assert not rows(r, "ICMP") and r["metrics"]["lost"] == 1
    assert rows(r, "LOST")[0]["data"]["reason"] == "ttl_expired"


def test_rip_only_has_udp_520_but_no_user_traffic():
    p = sample("campus.project.json")
    p["settings"].update(captureInputs=True, captureBuiltins=True, coldArp=True, warmupMs=0)
    p["flows"], p["actions"] = [], [dict(linkId="L14", tMs=4000, up=False)]
    p["lab"] = dict(layer="network", goal="rip", enabled=["rip", "ipv4", "ppp"], inputs=[], endMs=9000)
    r = run(p)
    assert not rows(r, "SEND") and not rows(r, "ARP")
    assert rows(r, "RIP_TX") and rows(r, "RIP_RX")
    assert any(e["tMs"] >= 4000 for e in rows(r, "ROUTE"))
    assert {e["data"]["inputs"]["dst_port"] for e in rows(r, "PROTOCOL")
            if e["data"]["protocol"] == "udp" and e["data"]["role"] == "send"} == {520}


@pytest.mark.parametrize("layer,enabled", [
    ("transport", ["udp"]), ("application", ["dns"]), ("application", ["dns", "udp"]),
    ("application", ["dns", "udp", "ipv4"]), ("network", ["ipv4"]),
])
def test_ideal_service_reuses_same_topology_and_hides_absent_layers(layer, enabled):
    p = network()
    p["lab"].update(layer=layer, goal=enabled[0], enabled=enabled)
    f = p["flows"][0]
    if "dns" in enabled:
        f.update(traffic=dict(kind="dns", name="lab.test", answerIp="192.0.2.7"), ipBytes=54)
    if layer == "transport":
        f.update(traffic=dict(kind="udp", srcPort=5001, dstPort=6001), ipBytes=200)
    r = run(p)
    assert not rows(r, "TX") and rows(r, "HANDOFF")
    assert r["metrics"]["delivered"] == 1
    assert {e["data"]["protocol"] for e in rows(r, "PROTOCOL")} == set(enabled)
    if "dns" in enabled:
        assert rows(r, "DNS")[-1]["data"]["address"] == "192.0.2.7"
        assert rows(r, "DNS")[-1]["data"]["phase"] == "returned"


@pytest.mark.parametrize("key,stack,enabled", [
    ("tcp", [], ["tcp"]), ("http", ["tcp"], ["http"]), ("http", ["tcp"], ["http", "tcp"]),
    ("temperature", [], ["temperature"]), ("temperature", [], ["temperature", "udp"]),
    ("mail", ["tcp"], ["mail"]),
])
def test_programmable_ends_can_run_without_physical_services(key, stack, enabled):
    from tests.core.test_extensions import project
    p = project(key, *stack)
    f = p["flows"][0]
    f["traffic"]["dstPort"] = {"mail": 25, "http": 80}.get(key, 6200)
    p["lab"] = dict(layer="transport" if key == "tcp" else "application",
                    enabled=enabled, goal=key, inputs=[], endMs=3000)
    r = run(p)
    assert {e["data"]["protocol"] for e in rows(r, "EXTENSION") + rows(r, "PROTOCOL")} == set(enabled)
    assert rows(r, "HANDOFF") and not rows(r, "TX")
    assert r["metrics"]["delivered"] == 1


def envelope(p):
    return dict(v=1, type="run.start", runId="plan", payload=dict(project=p, trusted=True))


@pytest.mark.parametrize("field,value", [
    ("name", "另一个协议"), ("openEvent", True), ("layer", "transport"), ("lower", "wire")])
def test_release_rejects_extending_the_protocol_namespace(field, value):
    from tests.core.test_extensions import project
    p = project("temperature")
    p["extensions"][0][field] = value
    if field == "layer":
        p["extensions"][0].update(lower="ipv4", number=253)
    validate_project(p, for_run=False)
    with pytest.raises(WireError):
        validate_message(envelope(p))


def test_manager_catalog_applies_to_both_user_execution_paths_before_loading(tmp_path):
    from tests.core.test_extensions import project
    from netsim.wire.release import check_eligibility
    p = project("water")
    p["flows"][0]["traffic"]["values"] = dict(depth=426)
    validate_message(envelope(p))
    r = run(p)
    assert rows(r, "EXTENSION")[-1]["data"]["observations"] == dict(height=42.6)
    item = p["extensions"][0]
    version = deepcopy(item["programs"][0])
    version.update(id="water-mine", revision=2)
    version["source"] = version["source"].replace("/ 10", "/ 100")
    item["programs"].append(version)
    item["receive"] = version["id"]
    check_eligibility(validate_project(p))
    assert rows(run(p), "EXTENSION")[-1]["data"]["observations"] == dict(height=4.26)
    trial = dict(v=1, type="extension.test", runId="test", payload=dict(
        protocol="water", extensions=[item], values={}, body="", srcPort=51000, dstPort=9200, trusted=True))
    validate_message(trial)
    flag = tmp_path / "registered"
    version["source"] = version["source"].replace('"height"', '"unknown"') + f'\nopen({str(flag)!r},"w").close()'
    validate_project(p, for_run=False)
    for msg in (trial, envelope(p)):
        with pytest.raises(WireError, match="已发布接口"):
            validate_message(msg)
    assert not flag.exists()
    item.update(id="other")
    p["flows"][0]["traffic"].update(protocol="other")
    with pytest.raises(WireError, match="未收录"):
        validate_message(envelope(p))


def test_link_evidence_honors_different_capture_and_disabled_states():
    p = lab()
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    r = run(p)
    assert not rows(r, "PROTOCOL") and len(rows(r, "LAB_OUTPUT")) == 3
    p = lab()
    p["nodes"][1]["protocolRoles"] = {"line": {"receive": None}}
    assert not rows(run(p), "PROTOCOL_OFF")
    p["lab"]["enabled"].append("line")
    assert len(rows(run(p), "PROTOCOL_OFF")) == 2
    p["nodes"][1]["protocolRoles"].clear()
    p["nodes"][-1]["protocolRoles"] = {"bridge": {"forward": None}}
    r = run(p)
    assert not rows(r, "SWITCH") and len(rows(r, "PROTOCOL_OFF")) == 3


def test_conditional_native_input_and_edited_evidence():
    p = lab()
    p["lab"]["inputs"][1].update(startMs=50, when=dict(event="LAB_OUTPUT", nodeId="B", nth=1))
    p["lab"]["inputs"][2].update(startMs=1, when=dict(event="RX", nodeId="A", nth=2))
    r = run(p)
    assert [e["tMs"] for e in rows(r, "LAB_INPUT")] == [100, 154]
    tampered = deepcopy(r)
    rows(tampered, "TRIGGER")[0]["data"]["dueMs"] += 10
    with pytest.raises(WireError, match="触发"):
        verify_project(p, tampered)
    rows(r, "LAB_OUTPUT")[0]["data"]["payload"] = "deaf"
    with pytest.raises(WireError, match="解码"):
        validate_message(dict(v=1, type="run.completed", runId="lab", payload=r))


def test_selected_switch_path_is_checked_before_loading_code():
    p = lab()
    p["lab"]["enabled"].remove("bridge")
    with pytest.raises(WireError, match="交换转发") as info:
        validate_project(p)
    assert info.value.path == "/lab/enabled"
    p["lab"]["inputs"] = []
    assert not run(p)["events"]


def test_program_faults_are_not_a_requirements_error():
    p = lab()
    p["nodes"][-1]["protocolRoles"] = {"bridge": {"forward": None}}
    r = run(p)
    assert not rows(r, "LAB_OUTPUT") and rows(r, "PROTOCOL_OFF")


@pytest.mark.parametrize("name", ["23-short-ip", "24-short-udp", "25-arp", "26-ppp"])
def test_short_payloads_and_network_port_services(name):
    from tests.core.lab_cases import cases
    p = next(p for n, p in cases() if n == name)
    r = run(p)
    if "short" in name:
        assert r["metrics"]["delivered"] == 1
        assert bool(rows(r, "TX")) == ("ip" in name)
    else:
        assert not rows(r, "SEND") and not rows(r, "ROUTE")
        assert not rows(r, "RIP_TX") and not rows(r, "SUBNET")
        if name == "25-arp":
            assert any(e["nodeId"] == "PC-A" and e["data"]["outcome"] == "learned" for e in rows(r, "ARP"))
        else:
            assert [e["nodeId"] for e in rows(r, "LAB_OUTPUT")] == ["R2"]
            assert rows(r, "LAB_OUTPUT")[0]["data"]["payload"] == "007e7dff"
            assert "7d5e7d5d" in rows(r, "TX")[0]["data"]["frameHex"]


def test_sweep_native_inputs_use_real_counts_and_provenance():
    from netsim import study
    p = lab()
    plan = dict(format="python-lab-study", version=1, name="输入对比",
                sweep=dict(variable="input.third.count", values=[1, 2, 3]), rules=[
                    dict(metric="labOutput", nodeId="B", flowId="third", op="==", expected=[1, 2, 3]),
                    dict(metric="labForward", nodeId="S1", flowId="first", op="==", expected=2),
                    dict(metric="labFiltered", nodeId="C", op="==", expected=1)])
    for i, row in enumerate(study.plan(dict(project=p, study=plan))["rows"]):
        m = dict(v=1, type="run.completed", runId="compare", payload=run(row["project"]))
        result = study.evaluate(dict(project=p, study=plan, index=i, message=m))
        assert result["status"] == "pass"


def test_icmp_echo_roles_are_independently_programmable():
    from netsim.hardware import CONTRACTS
    from netsim.runner.roles import trial
    import json
    folder = CONTRACTS / "protocols"
    library = json.loads((folder / "echo.library.json").read_bytes())
    for vector in json.loads((folder / "callback-cases.json").read_bytes())["cases"]:
        if vector["case"]["callback"].startswith("on_echo_"):
            assert trial(dict(protocols=library, case=vector["case"], trusted=True))["result"] == vector["result"]
    p = network()
    p["protocols"] = library
    p["flows"][0].update(ipBytes=37, traffic=dict(kind="echo", reply=True))
    r = run(p)
    assert rows(r, "ECHO")[-1]["data"]["phase"] == "returned"
    assert [e["nodeId"] for e in rows(r, "PROTOCOL") if e["data"]["programId"] == "echo-v1"] == ["PC-A", "PC-B"]
    p["nodes"][-1]["protocolRoles"] = {"icmp": {"responder": None}}
    r = run(p)
    assert rows(r, "PROTOCOL_OFF")[-1]["data"]["role"] == "responder"
    assert not any(e["data"]["phase"] == "returned" for e in rows(r, "ECHO"))
    del p["nodes"][-1]["protocolRoles"]
    src = library["programs"][0]
    src["source"] = src["source"].replace('if len(raw) < 8', 'if True or len(raw) < 8')
    r = run(p)
    assert rows(r, "DROP")[-1]["data"]["reason"] == "icmp_echo_responder_drop"
