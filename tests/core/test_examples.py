"""Cross-check D1 synthetic fixtures without loading a project's Python program."""

import ast
from copy import deepcopy
from ipaddress import IPv4Address
from pathlib import Path
from struct import iter_unpack, unpack
from unittest.mock import Mock
from zlib import crc32

import pytest

from netsim.api import check_bridge, check_rip
from netsim.wire import WireError, loads_json, validate_message, validate_project


EXAMPLES = Path(__file__).resolve().parents[2] / "contracts" / "v1" / "examples"


def example(name):
    return loads_json((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))


def test_draft_and_successful_exchange():
    draft = example("blank.project")
    validate_project(draft, for_run=False)
    assert all(draft[key] == [] for key in ("nodes", "links", "programs", "flows", "actions"))
    with pytest.raises(WireError) as exc:
        validate_project(draft)
    assert exc.value.path == "/nodes"

    project = example("lan3.project")
    validate_project(project)
    types = ("run.start", "run.accepted", "run.completed")
    start, accepted, completed = map(example, types)
    for message, kind in zip((start, accepted, completed), types):
        assert message["type"] == kind
        validate_message(message)
    assert start["runId"] == accepted["runId"] == completed["runId"]
    assert start["payload"] == {"project": project, "trusted": True}
    assert completed["payload"]["build"] == "d1-synthetic"
    assert completed["payload"]["warnings"]
    initial = completed["payload"]["initial"]
    for node in project["nodes"]:
        state = initial["nodes"][node["id"]]
        assert all(state[table] == [] for table in ("arp", "fdb", "routes", "reassembly"))
        for port in node["ports"]:
            assert {"id": port["id"], **state["ports"][port["id"]]} == {**port, "up": True}
    assert initial["links"] == {link["id"]: {"up": link["up"], "epoch": 0} for link in project["links"]}


def test_error_locations_refer_to_the_failed_inputs():
    bad_port = example("invalid-port.error")
    validate_message(bad_port)
    with pytest.raises(WireError) as exc:
        validate_project(example("invalid-port.project"))
    for field in ("code", "path", "nodeId", "message"):
        assert bad_port["payload"][field] == getattr(exc.value, field)

    project = example("script.project")
    validate_project(project)  # Source is data at submission. Only parse its syntax here.
    error = example("script.error")
    validate_message(error)
    p = error["payload"]
    assert p["code"] == "PROGRAM_SYNTAX" and p["path"] == "/programs/1/source"
    switch = next(node for node in project["nodes"] if node["id"] == p["nodeId"])
    assert switch["bindings"]["bridge"] == p["programId"] == project["programs"][1]["id"]
    assert project["programs"][0] == example("lan3.project")["programs"][0]
    ast.parse(project["programs"][0]["source"])
    with pytest.raises(SyntaxError) as syntax:
        ast.parse(project["programs"][1]["source"])
    assert (syntax.value.lineno, syntax.value.offset) == (p["line"], p["column"])


def check_udp(frame, send):
    # All lan3 IP datagrams have a 20-byte header and an even number of payload bytes.
    ip, udp = frame[14:34], frame[34:-4]
    assert ip[:2] == b"\x45\x00"
    assert unpack("!HHHBB", ip[2:10]) == (send["ipBytes"], send["packetId"], 0, send["ttl"], 17)
    assert ip[12:] == IPv4Address(send["src"]).packed + IPv4Address(send["dst"]).packed
    assert len(udp) + 20 == send["ipBytes"]
    assert unpack("!HHH", udp[:6]) == (40000, 9000, len(udp))
    pseudo = ip[12:] + b"\x00\x11" + udp[4:6]
    for data in (ip, pseudo + udp):
        assert sum(word for (word,) in iter_unpack("!H", data)) % 65535 == 0
    packet = send["packetId"]
    assert udp[8:12] == packet.to_bytes(4, "big")
    assert udp[12:] == bytes((packet * 37 + i * 13) % 256 for i in range(4, 100))


def test_frames_match_links_bytes_and_arrivals():
    links = {link["id"]: link for link in example("lan3.project")["links"]}
    events = example("run.completed")["payload"]["events"]
    sends, flights, seen = {}, {}, set()
    for event in events:
        data, trace = event["data"], event["traceId"]
        if event["parentSeq"] is not None:
            assert trace == events[event["parentSeq"] - 1]["traceId"]
        if event["kind"] == "SEND":
            sends[trace] = data
        elif event["kind"] == "TX":
            assert data["from"] == {"nodeId": event["nodeId"], "portId": event["portId"]}
            frame = bytes.fromhex(data["frameHex"])
            assert len(frame) == data["frameBytes"]
            assert crc32(frame[:-4]) == int.from_bytes(frame[-4:], "little")
            if frame[12:14] == b"\x08\x00":
                check_udp(frame, sends[trace])
            else:
                assert len(frame) == 64 and frame[12:14] == b"\x08\x06"
                assert frame[6:12] == frame[22:28]  # Ethernet and ARP sender MAC
            link = links[data["linkId"]]
            assert [data["from"], data["to"]] in ([link["a"], link["b"]], [link["b"], link["a"]])
            assert data["queuedMs"] == 0 and data["delayMs"] == link["delayMs"]
            rate = link["rateKbps"]
            assert data["txMs"] == (8 * len(frame) + rate - 1) // rate
            assert data["arrivalMs"] == event["tMs"] + data["txMs"] + data["delayMs"]
            assert data["frameId"] not in seen
            seen.add(data["frameId"])
            flights[data["frameId"]] = event
        elif event["kind"] == "RX":
            assert data["to"] == {"nodeId": event["nodeId"], "portId": event["portId"]}
            tx = flights.pop(data["frameId"])
            assert (event["parentSeq"], event["tMs"]) == (tx["seq"], tx["data"]["arrivalMs"])
            assert data.items() <= tx["data"].items()
    assert not flights and len(seen) == 9


def test_replay_table_changes_and_bridge_snapshots():
    replay = example("run.completed")["payload"]
    bridge = iter(example("policy-cases")["bridge"])
    nodes = deepcopy(replay["initial"]["nodes"])
    events = replay["events"]
    assert [e["tMs"] for e in events[4:8]] == [261] * 4
    assert events[13]["parentSeq"] == 11  # The other broadcast copy went to C at seq 12.
    for event in events:
        data, node = event["data"], event["nodeId"]
        if event["kind"] == "SWITCH":
            case = next(bridge)
            fdb = {row["mac"]: row["portId"] for row in nodes[node]["fdb"]}
            rx = events[event["parentSeq"] - 1]
            frame = bytes.fromhex(events[rx["parentSeq"] - 1]["data"]["frameHex"])
            assert data["ingress"] == rx["portId"] == event["portId"]
            assert (data["dstMac"], data["srcMac"]) == (frame[:6].hex(":"), frame[6:12].hex(":"))
            assert case["inputs"] == {
                "ingress": event["portId"], "ports": sorted(nodes[node]["ports"]),
                "now_ms": event["tMs"], "fdb": fdb,
                "frame": {"src": data["srcMac"], "dst": data["dstMac"],
                          "ether_type": int.from_bytes(frame[12:14], "big")},
            }
            assert case["expected"].items() <= data.items()
            copies = [e for e in events if e["parentSeq"] == event["seq"] and e["kind"] == "TX"]
            assert [e["portId"] for e in copies] == data["outputs"]
            assert all(bytes.fromhex(e["data"]["frameHex"]) == frame for e in copies)
        for patch in data.get("patch", []):
            root, key, target, table = patch["path"].split("/")
            assert (root, key, target) == ("", "nodes", node) and table in nodes[node]
            nodes[node][table] = patch["value"]
    assert next(bridge, None) is None
    assert {r["portId"]: r["learnedMs"] for r in nodes["S1"]["fdb"]} == {"p1": 1262, "p2": 306}
    assert nodes["A"]["arp"][0]["expiresMs"] == 60272
    assert nodes["B"]["arp"][0]["expiresMs"] == 60294
    assert not nodes["C"]["arp"]


def test_both_datagrams_delivered_once():
    replay = example("run.completed")["payload"]
    events, metrics = replay["events"], replay["metrics"]
    assert [e["seq"] for e in events] == list(range(1, 35))
    assert [e["tMs"] for e in events] == sorted(e["tMs"] for e in events)
    assert (metrics["sent"], metrics["delivered"], metrics["lost"], metrics["pending"]) == (2, 2, 0, 0)
    flows = example("lan3.project")["flows"]
    for flow, packet, done in zip(flows, metrics["packets"], [318, 1274], strict=True):
        trace = [e for e in events if e["traceId"] == packet["traceId"]]
        (send,) = [e for e in trace if e["kind"] == "SEND"]
        (deliver,) = [e for e in trace if e["kind"] == "DELIVER"]
        assert send["data"]["flowId"] == flow["id"] == packet["flowId"]
        assert send["tMs"] == packet["sentMs"] == flow["startMs"]
        assert deliver["tMs"] == packet["doneMs"] == done
        assert deliver["data"] == {"dst": send["data"]["dst"], "ipBytes": flow["ipBytes"]}
        data_hops = [e["nodeId"] for e in trace if e["kind"] == "RX" and e["data"]["frameBytes"] == 146]
        assert [send["nodeId"], *data_hops] == packet["path"] == [flow["source"], "S1", flow["target"]]
        assert packet["status"] == "delivered" and packet["reason"] is None
    assert [e["seq"] for e in events if e["nodeId"] == "C"] == [12, 13]
    assert events[30]["data"]["outputs"] == ["p2"]
    assert replay["endMs"] == 3750


def test_local_policy_vectors_pass_the_api_with_stub_decisions():
    cases = example("policy-cases")
    assert {c["expected"]["action"] for c in cases["rip"]} == {"install", "refresh", "invalidate", "ignore"}
    program = Mock()
    for case in cases["bridge"]:
        program.on_frame.return_value = case["expected"]
        assert check_bridge(program, **case["inputs"]) == case["expected"]
    for case in cases["rip"]:
        program.on_entry.return_value = case["expected"]
        assert check_rip(program, **case["inputs"]) == case["expected"]
