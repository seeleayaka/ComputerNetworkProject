"""Reject corrupt terminal recordings before the UI replays any event."""

from pathlib import Path

import pytest
from pydantic import TypeAdapter

from netsim.wire import WireError, loads_json, validate_message
from netsim.wire.events import Event

EXAMPLE = Path(__file__).resolve().parents[2] / "contracts/v1/examples/run.completed.json"


@pytest.fixture
def message():
    return loads_json(EXAMPLE.read_text(encoding="utf-8"))


@pytest.mark.parametrize(("index", "field", "value"), [
    (0, "seq", 0), (2, "seq", 2), (1, "tMs", 249), (0, "parentSeq", 1),
    (0, "kind", "UNKNOWN"), (2, "portId", "missing"), (3, "nodeId", None),
    (3, "data.frameHex", "00"), (4, "data.frameId", "unknown"),
    (4, "data.epoch", 1), (4, "data.linkId", "missing"),
    (5, "data.patch", [{"path": "/nodes/unknown/fdb", "value": []}]),
    (5, "data.patch", [{"path": "/nodes/S1/ports/p9/up", "value": False}]),
    (5, "data.patch", [{"path": "/nodes/S1/fdb", "value": True}]),
    (5, "data.patch", [{"path": "/nodes/S1/__proto__", "value": []}]),
    (24, "data.ipBytes", 129), (25, "data.packetId", 1), (25, "traceId", "udp-1"),
    (33, "traceId", "udp-1"),
])
def test_broken_event_order_references_and_data(message, index, field, value):
    event = message["payload"]["events"][index]
    if field.startswith("data."):
        event = event["data"]
        field = field.removeprefix("data.")
    event[field] = value
    with pytest.raises(WireError):
        validate_message(message)


@pytest.mark.parametrize(("field", "value"), [
    ("pending", 1), ("sent", 3), ("lost", 1), ("delivered", 1), ("fragments", 1),
    ("packets", []), ("packet.doneMs", 0), ("packet.status", "lost"), ("packet.ordinal", 2),
    ("packet.fragments", 1), ("packet.path", ["unknown"]),
])
def test_completed_counts_must_match_events(message, field, value):
    metrics = message["payload"]["metrics"]
    if field.startswith("packet."):
        metrics = metrics["packets"][0]
        field = field.removeprefix("packet.")
    metrics[field] = value
    with pytest.raises(WireError):
        validate_message(message)


@pytest.mark.parametrize("route", [
    ["B", "A"],                    # both endpoints exist, but there is no direct hop
    ["B", "C", "A"],              # C only receives an unrelated flooded copy
    ["B", "S1", "C", "S1", "A"],  # S1 -> C exists, C -> S1 never happened
    ["B", "S1", "S1", "A"],
    ["B", "S1", "A", "S1", "B", "S1", "A"],  # request and reply are ARP, not data hops
])
def test_path_needs_ordered_receive_evidence_for_each_hop(message, route):
    validate_message(message)
    message["payload"]["metrics"]["packets"][0]["path"] = route
    with pytest.raises(WireError) as failure:
        validate_message(message)
    assert failure.value.path.startswith("/payload/metrics/packets/0/path/")


def test_hops_cannot_be_borrowed_from_a_different_original(message):
    # Every cable exists and B -> S1 -> A was used by the first packet, not the second.
    message["payload"]["metrics"]["packets"][1]["path"] = ["A", "S1", "B", "S1", "A", "S1", "B"]
    with pytest.raises(WireError, match="路径"):
        validate_message(message)


def test_lost_is_terminal_but_local_drop_is_not(message):
    payload = message["payload"]
    last = payload["events"][-1]
    last.update(kind="DROP", data={"reason": "timeout"})
    payload["metrics"].update(delivered=1, lost=1)
    payload["metrics"]["packets"][-1].update(status="lost", reason="timeout")
    with pytest.raises(WireError):
        validate_message(message)
    last["kind"] = "LOST"
    validate_message(message)
    payload["endMs"] = last["tMs"] - 1
    with pytest.raises(WireError):
        validate_message(message)


@pytest.mark.parametrize("prefix", [["A"], ["A", "S1"]])
def test_unfragmented_loss_path_cannot_stop_before_the_local_drop(message, prefix):
    payload = message["payload"]
    events = payload["events"]
    # Retain both receipts A -> S1 -> B and insert a protocol decision
    # between the last RX and the router's DROP, as in programmable mode.
    last = events[-1]
    payload["protocolRoles"] = {"ipv4": {"forward": "test-ipv4"}}
    last.update(kind="PROTOCOL", data=dict(protocol="ipv4", role="forward", callback="on_forward",
                programId="test-ipv4", action="ttl_exceeded", reason="TTL 耗尽", outputs={"packets": []}))
    for kind in ("DROP", "LOST"):
        events.append(dict(last, kind=kind, seq=len(events) + 1, parentSeq=len(events),
                           data={"reason": "ttl_expired"}))
    payload["metrics"].update(delivered=1, lost=1)
    packet = payload["metrics"]["packets"][-1]
    packet.update(status="lost", reason="ttl_expired")
    validate_message(message)
    packet["path"] = prefix
    with pytest.raises(WireError, match="路径") as failure:
        validate_message(message)
    assert failure.value.path == "/payload/metrics/packets/1/path"


def test_split_counts_all_generated_fragments_once_per_original(message):
    payload = message["payload"]
    last = payload["events"].pop()
    header = dict(hex="00" * 20, src="192.168.1.10", dst="192.168.1.20", ttl=64,
                  protocol=17, ident=2, len=128, df=False, mf=False, offset=0, checksum=0)
    route = dict(prefix="192.168.1.0/24", metric=1, via=None, portId="p2", direct=True, updatedMs=0)
    data = dict(ingress="p1", egress="p2", mtu=84, route=route, headerIn=header,
                headersOut=[dict(header, len=84, mf=True), dict(header, len=64, offset=8)])
    payload["events"].append(dict(last, kind="SPLIT", nodeId="S1", portId="p2", data=data))
    payload["events"].append(dict(last, seq=35, parentSeq=34))
    payload["metrics"]["fragments"] = 2
    with pytest.raises(WireError):
        validate_message(message)
    payload["metrics"]["packets"][-1]["fragments"] = 2
    validate_message(message)
    data["headersOut"].reverse()
    validate_message(message)  # Wire order is chosen by the student's program.
    data["headersOut"][0] = data["headersOut"][1]
    with pytest.raises(WireError, match="输出分片"):
        validate_message(message)


def test_all_event_kinds_have_a_typed_payload_and_required_fields():
    schema = TypeAdapter(Event).json_schema()
    definitions = schema["$defs"]
    mapping = schema["discriminator"]["mapping"]
    assert set(mapping) == set(
        "LAB_INPUT LAB_OUTPUT TRIGGER CONTROL HANDOFF LINK SEND BLOCKED PROTOCOL PROTOCOL_OFF SUBNET TX RX WIRE_DROP ARP SWITCH RIP_TX RIP_RX ROUTE FORWARD "
        "SPLIT REASSEMBLED ICMP ECHO DNS EXTENSION DROP DELIVER LOST".split()
    )
    for reference in mapping.values():
        record = definitions[reference.split("/")[-1]]
        assert set(record["required"]) == {
            "seq", "tMs", "kind", "nodeId", "portId", "traceId", "parentSeq", "data"
        }
        payload = definitions[record["properties"]["data"]["$ref"].split("/")[-1]]
        assert payload["required"] and "patch" in payload["properties"]
