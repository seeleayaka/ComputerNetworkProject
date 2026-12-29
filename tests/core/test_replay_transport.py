"""Reject wire histories that look plausible structurally but cannot be replayed."""
from copy import deepcopy

import pytest

from netsim.hardware.observe import inspect_node
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service.app import message, sample
from netsim.wire import WireError, validate_message


def example():
    return sample("run.completed.json")


@pytest.mark.parametrize(("seq", "mutation"), [
    (4, lambda e: e.update(nodeId="A")),
    (4, lambda e: e["data"].update(medium="ppp")),
    (4, lambda e: e["data"].update(epoch=1)),
    (4, lambda e: e["data"].update(queuedMs=1)),
    (4, lambda e: e["data"].update(arrivalMs=262)),
    (5, lambda e: e.update(portId="p1")),
    (5, lambda e: e.update(parentSeq=2)),
    (6, lambda e: e["data"]["patch"][0].update(path="/nodes/A/fdb")),
    (6, lambda e: e["data"].update(patch=[dict(path="/links/LA/up", value=False)])),
    (7, lambda e: e["data"].update(linkId="LC")),
    (25, lambda e: e.update(nodeId="C")),
])
def test_mismatched_endpoints_parent_epochs_and_foreign_tables(seq, mutation):
    data = example()
    mutation(data["payload"]["events"][seq - 1])
    with pytest.raises(WireError):
        validate_message(data)


def test_sender_cannot_serialize_two_frames_in_the_same_direction_at_once():
    data = example()
    events = data["payload"]["events"]
    events[4] = deepcopy(events[3])
    events[4]["seq"] = 5
    events[4]["data"]["frameId"] = "other"
    with pytest.raises(WireError, match="重叠"):
        validate_message(data)


def test_completed_history_may_have_control_frames_beyond_the_horizon_but_none_overdue():
    data = example()
    payload = data["payload"]
    tx = deepcopy(payload["events"][3])
    tx.update(seq=35, tMs=payload["endMs"], parentSeq=None, traceId="background")
    tx["data"].update(frameId="control", arrivalMs=payload["endMs"] + 11)
    payload["events"].append(tx)
    validate_message(data)
    payload["endMs"] += 11
    with pytest.raises(WireError, match="已到期"):
        validate_message(data)


def test_link_patches_are_atomic_and_must_match_the_project_schedule():
    data = sample("lan3.project.json")
    data["actions"] = [dict(tMs=100, linkId="LC", up=False), dict(tMs=200, linkId="LC", up=True)]
    record = message("run.completed", "links", **simulate(data, load_programs(data)))
    first = record["payload"]["events"][0]
    assert first["kind"] == "LINK"
    broken = deepcopy(record)
    broken["payload"]["events"][0]["data"]["patch"].pop()
    with pytest.raises(WireError, match="LINK"):
        validate_message(broken)
    data["actions"][0]["tMs"] += 1
    with pytest.raises(WireError, match="通断"):
        inspect_node(data, "C", record)


def test_old_generation_cannot_arrive_after_a_fast_reconnect():
    data = sample("lan3.project.json")
    data["actions"] = [dict(tMs=260, linkId="LB", up=False), dict(tMs=261, linkId="LB", up=True)]
    record = message("run.completed", "stale", **simulate(data, load_programs(data)))
    stale, = [e for e in record["payload"]["events"] if e["kind"] == "WIRE_DROP"]
    stale["kind"] = "RX"
    del stale["data"]["reason"]
    with pytest.raises(WireError, match="旧代际"):
        validate_message(record)
