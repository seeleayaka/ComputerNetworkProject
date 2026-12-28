"""Static assembly checks. No protocol stack, scheduler or user code required."""

from copy import deepcopy
from dataclasses import asdict
from ipaddress import IPv4Network
from pathlib import Path

import pytest

from netsim.api import Port
from netsim.core.topology import assemble
from netsim.wire import WireError, loads_json

EXAMPLES = Path(__file__).resolve().parents[2] / "contracts" / "v1" / "examples"


def example(name):
    return loads_json((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))


def port(name="eth", medium="ethernet", **values):
    return dict(id=name, medium=medium, mtu=1500, ip=None, bits=None, mac=None, gateway=None) | values


def node(name, kind, *ports):
    slot = {"router": "rip", "switch": "bridge"}.get(kind)
    return dict(id=name, type=kind, x=0, y=1, ports=list(ports),
                bindings={slot: slot} if slot else {})


def project(nodes, cables):
    data = example("blank.project")
    data["nodes"] = nodes
    data["programs"] = [
        dict(id=slot, slot=slot, name=slot, revision=1, source="raise AssertionError")
        for slot in ("bridge", "rip")
    ]
    for i, (a, b) in enumerate(cables):
        data["links"].append(dict(id=f"L{i}", a=dict(nodeId=a[0], portId=a[1]),
                                  b=dict(nodeId=b[0], portId=b[1]), up=True,
                                  rateKbps=1000, delayMs=30))
    return data


def network(p):
    return IPv4Network((p.ip, p.bits), strict=False)


def test_sample_matches_d1_initial_without_mutating_saved_project():
    data = example("lan3.project")
    saved = deepcopy(data)
    expected = example("run.completed")["payload"]["initial"]["nodes"]
    actual, warnings = assemble(data)
    assert data == saved
    assert warnings == []
    for name, ports in actual.items():
        for key, resolved in ports.items():
            assert isinstance(resolved, Port)
            assert asdict(resolved) == {"id": key, **expected[name]["ports"][key]}


@pytest.mark.parametrize(("name", "path"), [
    ("blank.project", "/nodes"), ("invalid-port.project", "/links/1/a/portId"),
])
def test_existing_validation_errors_keep_their_project_pointer(name, path):
    with pytest.raises(WireError) as error:
        assemble(example(name))
    assert error.value.path == path


def test_two_switches_reserve_explicit_addresses_and_use_stable_ids():
    data = project([
        node("swZ", "switch", port("mid"), port("b"), port("a"), port("free")),
        node("D", "host", port(ip="192.168.30.1", mac="02:00:00:00:00:01")),
        node("A", "host", port()), node("C", "host", port()), node("B", "host", port()),
        node("swA", "switch", port("mid"), port("a"), port("b")),
    ], [
        (("swZ", "a"), ("D", "eth")), (("swA", "b"), ("B", "eth")),
        (("C", "eth"), ("swZ", "b")), (("swA", "a"), ("A", "eth")),
        (("swZ", "mid"), ("swA", "mid")),
    ])
    data["links"][-1]["up"] = False
    data["actions"] = [dict(linkId="L4", tMs=0, up=True)]
    saved = deepcopy(data)
    actual, warnings = assemble(data)
    assert data == saved and not warnings
    assert list(actual) == sorted(actual)
    assert all(list(ports) == sorted(ports) for ports in actual.values())
    assert not actual["swZ"]["mid"].up and not actual["swA"]["mid"].up
    assert not actual["swZ"]["free"].up and actual["swZ"]["a"].up
    hosts = [actual[key]["eth"] for key in "ABCD"]
    assert {network(p) for p in hosts} == {IPv4Network("192.168.30.0/24")}
    assert len({p.ip for p in hosts}) == len({p.mac for p in hosts}) == 4
    assert all(p.gateway is None and not int(p.mac[:2], 16) & 1 for p in hosts)
    assert hosts[-1].ip == "192.168.30.1" and hosts[-1].mac == "02:00:00:00:00:01"

    data["nodes"].reverse()
    data["links"].reverse()
    for device in data["nodes"]:
        device["x"] += 150
        device["ports"].reverse()
    for cable in data["links"]:
        cable["a"], cable["b"] = cable["b"], cable["a"]
    assert assemble(data) == (actual, warnings)


def test_isolated_devices_and_uncabled_ports_are_retained_and_down():
    data = project([
        node("empty", "router"), node("spare", "switch", port("free")),
        node("pc", "host", port()), node("r", "router", port("lan"), port("serial", "ppp")),
    ], [])
    actual, warnings = assemble(data)
    assert not warnings and actual["empty"] == {}
    assert all(not p.up for ports in actual.values() for p in ports.values())
    assert actual["pc"]["eth"].bits == 24 and actual["pc"]["eth"].mac
    assert actual["spare"]["free"].ip is None
    assert actual["r"]["serial"].mac is None and actual["r"]["serial"].bits == 30


def test_distinct_lans_select_gateway_and_reserve_custom_prefix_before_automatic_one():
    data = project([
        node("R", "router", port("east", bits=25), port("west")),
        node("A", "host", port()), node("Z", "host", port(ip="192.168.0.130", gateway="192.168.0.254")),
    ], [(("A", "eth"), ("R", "west")), (("Z", "eth"), ("R", "east"))])
    actual, warnings = assemble(data)
    assert not warnings
    east, west = actual["R"]["east"], actual["R"]["west"]
    assert not network(east).overlaps(network(west))
    assert actual["Z"]["eth"].bits == 25 and east.ip == "192.168.0.254"
    assert actual["A"]["eth"].gateway == west.ip and network(west) == network(actual["A"]["eth"])
    assert east.mac and west.mac and east.mac != west.mac


def test_wrong_host_mask_and_off_link_gateway_are_preserved_with_warnings():
    data = project([
        node("R", "router", port("east", ip="192.168.10.1"), port("west", ip="192.168.20.1")),
        node("A", "host", port(ip="192.168.10.10", bits=16, gateway="172.16.1.1")),
        node("B", "host", port(ip="192.168.20.10", bits=24)),
    ], [(("A", "eth"), ("R", "east")), (("B", "eth"), ("R", "west"))])
    actual, warnings = assemble(data)
    a = actual["A"]["eth"]
    assert a.bits == 16 and a.gateway == "172.16.1.1"
    assert actual["B"]["eth"].gateway == "192.168.20.1"
    assert any("A.eth" in w and "掩码" in w for w in warnings)
    assert any("A.eth" in w and "网关" in w for w in warnings)


def test_wrong_remote_gateway_does_not_occupy_a_ppp_peer_address():
    data = project([
        node("A", "host", port(ip="192.168.30.1", gateway="10.0.0.2")),
        node("B", "router", port("edge", "ppp", ip="10.0.0.1")),
        node("C", "router", port("edge", "ppp")),
    ], [(("B", "edge"), ("C", "edge"))])
    actual, warnings = assemble(data)
    assert actual["C"]["edge"].ip == actual["A"]["eth"].gateway == "10.0.0.2"
    assert len(warnings) == 1 and "网关" in warnings[0]


def test_ppp_ring_reserves_the_last_explicit_subnet_and_keeps_directional_mtu():
    data = project([
        node("X", "router", port("xy", "ppp", mtu=620), port("xz", "ppp")),
        node("Y", "router", port("yz", "ppp"), port("yx", "ppp")),
        node("Z", "router", port("zy", "ppp", ip="10.0.0.2"), port("zx", "ppp")),
    ], [(("Y", "yx"), ("X", "xy")), (("X", "xz"), ("Z", "zx")), (("Z", "zy"), ("Y", "yz"))])
    actual, warnings = assemble(data)
    assert not warnings
    assert actual["X"]["xy"].mtu == 620 and actual["Y"]["yx"].mtu == 1500
    assert actual["Y"]["yz"].ip == "10.0.0.1"
    assert actual["X"]["xy"].ip == "10.0.0.5" and actual["X"]["xz"].ip == "10.0.0.9"
    for link in data["links"]:
        a, b = (actual[e["nodeId"]][e["portId"]] for e in (link["a"], link["b"]))
        assert a.bits == b.bits == 30 and a.mac is b.mac is None
        assert network(a) == network(b)
        assert {a.ip, b.ip} == {str(ip) for ip in network(a).hosts()}


def test_layer_two_loop_rejected_even_if_last_cable_starts_down():
    data = project([node(n, "switch", port("a"), port("b")) for n in "ABC"], [
        (("A", "a"), ("B", "b")), (("B", "a"), ("C", "b")), (("C", "a"), ("A", "b")),
    ])
    data["links"][-1]["up"] = False
    with pytest.raises(WireError, match="二层环路") as error:
        assemble(data)
    assert error.value.path == "/links/2"


def test_two_gateway_ports_share_one_domain():
    data = project([
        node("Z", "router", port("lan")), node("S", "switch", port("a"), port("b")),
        node("A", "router", port("lan")),
    ], [(("A", "lan"), ("S", "a")), (("Z", "lan"), ("S", "b"))])
    with pytest.raises(WireError, match="网关") as error:
        assemble(data)
    assert error.value.nodeId == "Z" and error.value.path == "/nodes/0/ports/0/id"


def test_ppp_prefix_cannot_overlap_a_routed_lan():
    data = project([
        node("R", "router", port("lan", ip="10.0.0.1", bits=16), port("p", "ppp")),
        node("S", "router", port("p", "ppp", ip="10.0.2.2")),
    ], [(("R", "p"), ("S", "p"))])
    with pytest.raises(WireError, match="重叠") as error:
        assemble(data)
    assert error.value.path == "/nodes/1/ports/0/ip"


def test_exhausted_small_lan_never_allocates_a_network_or_broadcast_address():
    data = project([
        node("R", "router", port("lan", ip="172.16.1.1", bits=30)),
        node("S", "switch", port("a"), port("b"), port("r")),
        node("A", "host", port()), node("B", "host", port()),
    ], [(("R", "lan"), ("S", "r")), (("A", "eth"), ("S", "a")), (("B", "eth"), ("S", "b"))])
    with pytest.raises(WireError, match="没有可用地址") as error:
        assemble(data)
    assert error.value.path == "/nodes/3/ports/0/ip"


@pytest.mark.parametrize("ip", ["10.0.1.1", "10.0.0.0", "10.0.0.3"])
def test_ppp_endpoints_require_usable_ips_in_one_subnet(ip):
    data = project([
        node("X", "router", port("a", "ppp", ip="10.0.0.1")),
        node("Y", "router", port("a", "ppp", ip=ip)),
    ], [(("X", "a"), ("Y", "a"))])
    with pytest.raises(WireError) as error:
        assemble(data)
    assert error.value.path == "/nodes/1/ports/0/ip"
