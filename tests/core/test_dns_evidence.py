"""Offline DNS evidence. The fixture is a real run of C c14e0b4 with no callbacks selected."""
from copy import deepcopy
from pathlib import Path
from zlib import crc32

import pytest

from netsim.report import report
from netsim.wire import WireError, validate_message
from netsim.wire.files import read_json


@pytest.fixture
def pair():
    return read_json(Path(__file__).with_name("fixtures") / "dns-wire.json")


def test_client_address_and_round_trip_appear_only_when_the_response_arrives(pair):
    msg, project = pair["envelope"], pair["project"]
    records = [e for e in msg["payload"]["events"] if e["kind"] == "DNS"]
    assert [e["data"]["phase"] for e in records] == ["query", "received", "reply", "returned"]
    for i, event in enumerate(records):
        state = report(msg, project=project, seq=event["seq"])
        row, = state["dns"]
        assert row["phase"] == event["data"]["phase"]
        assert row["events"] == [e["seq"] for e in records[:i + 1]]
        assert row["address"] == ("192.0.2.7" if i == 3 else None)
        assert row["rttMs"] == (event["tMs"] if i == 3 else None)
        assert state["metrics"]["delivered"] == int(i >= 2)
    assert "dns" not in report(msg, seq=0)


@pytest.mark.parametrize("phase,key,bad", [
    ("query", "name", "else.test"), ("query", "txid", 2), ("query", "address", "192.0.2.7"),
    ("received", "raw", "00"), ("received", "phase", "returned"),
    ("reply", "phase", "ignored"), ("returned", "address", None), ("returned", "raw", "00"),
])
def test_reject_reserialized_dns_lies(pair, phase, key, bad):
    msg = pair["envelope"]
    row = next(e["data"] for e in msg["payload"]["events"] if e["kind"] == "DNS" and e["data"]["phase"] == phase)
    row[key] = bad
    with pytest.raises(WireError):
        validate_message(msg)


def test_missing_result_is_detected_even_if_application_counters_match(pair):
    msg = pair["envelope"]
    assert msg["payload"]["events"].pop()["data"]["phase"] == "returned"
    with pytest.raises(WireError):
        validate_message(msg)


def test_actual_udp_body_is_checked_after_a_valid_ethernet_crc(pair):
    msg = deepcopy(pair["envelope"])
    tx = next(e for e in reversed(msg["payload"]["events"]) if e["kind"] == "TX")
    body = bytearray.fromhex(tx["data"]["frameHex"])[:-4]
    body[-1] ^= 1
    tx["data"]["frameHex"] = (body + crc32(body).to_bytes(4, "little")).hex()
    with pytest.raises(WireError):
        validate_message(msg)
