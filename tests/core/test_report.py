"""Recompute visible metrics from prefixes and compare separately generated runs."""
import csv
from copy import deepcopy
from io import StringIO
import json
import sys

import pytest

from netsim.__main__ import main
from netsim.api import Registry
from netsim.hardware import CONTRACTS
from netsim.report import compare, packet_csv, report
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service.app import message, sample
from netsim.wire import WireError


def actual(data):
    return message("run.completed", "live", **simulate(data, load_programs(data)))


def rows(summary):
    return list(csv.DictReader(StringIO(packet_csv(summary).decode("utf-8"))))


def test_all_cursors_account_for_originals_without_exposing_future_delivery():
    result = sample("run.completed.json")
    before = deepcopy(result)
    for seq in range(35):
        summary = report(result, seq=seq)
        m = summary["metrics"]
        assert m["sent"] == m["pending"] + m["delivered"] + m["lost"]
        assert m["sent"] == (seq >= 1) + (seq >= 26)
        assert m["delivered"] == (seq >= 25) + (seq >= 34)
        assert len(rows(summary)) == m["sent"]
        for row in rows(summary):
            if row["status"] == "pending":
                assert row["doneMs"] == row["path"] == row["reason"] == ""
    assert report(result)["metrics"] == result["payload"]["metrics"]
    assert result == before


def test_same_time_prefix_and_rewind_restore_wire_copies_without_rerunning():
    result = sample("run.completed.json")
    assert report(result, seq=4)["inFlightTxSeq"] == [4]
    assert report(result, seq=5)["inFlightTxSeq"] == []
    at_seven = report(result, seq=7)
    assert at_seven["tMs"] == 261 and at_seven["inFlightTxSeq"] == [7]
    at_eight = report(result, seq=8)
    assert at_eight["tMs"] == 261 and at_eight["inFlightTxSeq"] == [7, 8]
    assert report(result, seq=7) == at_seven


@pytest.mark.parametrize("group_by", [None, "LA", "LB"])
def test_link_removes_its_own_visible_frames_before_their_scheduled_drop(group_by):
    project = sample("lan3.project.json")
    project["actions"] = [dict(linkId="LA", tMs=265, up=False), dict(linkId="LA", tMs=266, up=True)]
    msg = actual(project)
    events = msg["payload"]["events"]
    down, up = [e for e in events if e["kind"] == "LINK"]
    tx = {e["data"]["linkId"]: e["seq"] for e in events if e["kind"] == "TX" and e["tMs"] == 261}
    assert set(tx) == {"LA", "LC"}

    def visible(seq):
        return report(msg, seq=seq, project=project, link_id=group_by)["inFlightTxSeq"]

    assert visible(down["seq"] - 1) == sorted(tx.values())
    assert visible(down["seq"]) == visible(up["seq"]) == [tx["LC"]]
    later, = [e for e in events if e["kind"] == "WIRE_DROP" and e["parentSeq"] == tx["LA"]]
    assert later["tMs"] == 272 and later["data"]["reason"] == "link_changed_in_flight"
    assert tx["LA"] not in visible(later["seq"])
    assert visible(down["seq"] - 1) == sorted(tx.values())


def test_fault_windows_count_by_send_time_even_if_delivery_occurs_after_the_change():
    project = sample("lan3.project.json")
    project["actions"] = [dict(linkId="LC", tMs=t, up=up) for t, up in [(300, False), (1200, True)]]
    record = actual(project)
    summary = report(record, project=project, link_id="LC")
    windows = summary["windows"]
    assert [w["startMs"] for w in windows] == [0, 300, 1200]
    assert [w["sent"] for w in windows] == [1, 0, 1]
    assert [w["delivered"] for w in windows] == [1, 0, 1]
    assert [w["firstDeliveryMs"] for w in windows] == [318, None, 1274]
    partial = report(record, link_id="LC", seq=windows[1]["startSeq"])
    assert len(partial["windows"]) == 2
    assert partial["windows"][0]["pending"] == 1
    assert partial["windows"][0]["firstDeliveryMs"] is None
    assert partial["windows"][1]["routeDelayMs"] is None


def test_route_delays_come_from_observations_not_fixed_campus_values():
    data = sample("campus.project.json")
    data["flows"] = []
    prefix = "192.168.20.0/24"

    class RouteMarker:
        """Test the observer with deliberate timing markers, not a routing protocol."""
        def __init__(self, ctx, bindings):
            self.ctx = ctx
            self.row = None

        def on_send(self, *args): pass
        def on_frame(self, *args): pass

        def change(self, port, via, metric):
            old = self.row
            self.row = dict(prefix=prefix, portId=port, via=via, metric=metric, direct=False,
                            updatedMs=self.ctx.now_ms)
            self.ctx.emit("ROUTE", dict(
                prefix=prefix, before=old, after=self.row, reason="marker",
                patch=[dict(path="/nodes/R1/routes", value=[self.row])],
            ))

        def on_start(self):
            if self.ctx.node_id == "R1":
                self.change("ppp14", "10.0.14.2", 2)

        def on_link(self, port_id, up):
            if self.ctx.node_id == "R1" and self.ctx.now_ms >= 0:
                if not up:
                    self.change("ppp14", "10.0.14.2", 16)
                self.ctx.after("restore" if up else "away", 79 if up else 37)

        def on_timer(self, key):
            if key == "away":
                self.change("ppp12", "10.0.12.2", 4)
            else:
                self.change("ppp14", "10.0.14.2", 2)

    registry = Registry()
    for kind in ("host", "switch", "router"):
        registry.register(kind, RouteMarker)
    result = message("run.completed", "measure", **simulate(data, load_programs(data), registry=registry))
    summary = report(result, project=data, route=("R1", prefix), link_id="L14")
    assert [e["after"]["metric"] for e in summary["routes"]] == [2, 16, 4, 2]
    assert [w["routeDelayMs"] for w in summary["windows"]] == [None, 37, 79]
    assert all(w["firstDeliveryMs"] is None for w in summary["windows"])
    assert report(result, seq=0, route=("R1", prefix))["routes"][0]["seq"] == 0

    # Replacing the whole table for one prefix must preserve every other row,
    # even when the program emits rows in a different order after each change.
    other = dict(prefix="10.0.14.0/24", portId="ppp14", direct=True,
                 via=None, metric=1, updatedMs=0)
    payload = result["payload"]
    payload["initial"]["nodes"]["R1"]["routes"].append(other)
    changes = [e["data"] for e in payload["events"] if e["kind"] == "ROUTE"]
    for i, change in enumerate(changes):
        change["patch"][0]["value"].insert(i % 2, other.copy())
    assert report(result, route=("R1", prefix))["routes"] == summary["routes"]
    replacement = changes[1]["patch"][0]["value"]
    replacement[1]["metric"] = 11
    with pytest.raises(WireError, match="路由表补丁"):
        report(result)
    replacement[1]["metric"] = 1
    replacement.append(other.copy())
    with pytest.raises(WireError, match="重复前缀"):
        report(result)
    changes[1]["patch"] = []
    with pytest.raises(WireError, match="路由表补丁"):
        report(result)


def test_csv_quoting_and_missing_values_are_safe_for_spreadsheets():
    project = sample("lan3.project.json")
    project["links"][0]["up"] = False
    result = actual(project)
    for event in result["payload"]["events"]:
        if event["kind"] == "LOST":
            event["data"]["reason"] = '=1+1,"中文"'
    for packet in result["payload"]["metrics"]["packets"]:
        packet["reason"] = '=1+1,"中文"'
    output = rows(report(result))
    assert all(row["reason"] == "'=1+1,\"中文\"" for row in output)
    assert all(row["status"] == "lost" for row in output)
    assert result["payload"]["metrics"]["packets"][0]["reason"][0] == "="


def test_compare_ignores_run_id_and_matches_packets_by_flow_and_ordinal():
    data = sample("lan3.project.json")
    baseline = actual(data)
    another = dict(baseline, runId="another")
    assert compare(baseline, another) == dict(equal=True, firstSeq=None, path=None, changedPackets=[])
    data["programs"][0]["source"] = (CONTRACTS / "examples/bridge-flood.py").read_text("utf-8")
    change = compare(baseline, actual(data))
    assert not change["equal"] and change["firstSeq"] == 6
    assert change["path"] == "/events/5/data/learn"
    assert change["changedPackets"] == []
    data["flows"] = [data["flows"][0]]
    shorter = compare(baseline, actual(data))
    assert shorter["changedPackets"][-1]["flowId"] == "flow-A-B"
    assert shorter["changedPackets"][-1]["after"] is None


def test_summary_rejects_unpaired_inputs_and_unavailable_filters():
    record = sample("run.completed.json")
    for opts in (dict(seq=-1), dict(link_id="missing"), dict(route=("A", "invalid")),
                 dict(route=("unknown", "192.168.1.0/24")), dict(project=sample("direct.project.json"))):
        with pytest.raises(WireError):
            report(record, **opts)
    with pytest.raises(WireError):
        compare(record, sample("script.error.json"))


def test_cli_export_never_overwrites_and_compare_distinguishes_difference_from_error(
        tmp_path, monkeypatch, capsysbinary):
    original = CONTRACTS / "examples" / "run.completed.json"
    path = tmp_path / "逐包.csv"

    def invoke(*args):
        monkeypatch.setattr(sys, "argv", ["netsim", *map(str, args)])
        rc = main()
        out, err = capsysbinary.readouterr()
        return rc, json.loads(out or err)

    rc, result = invoke("report", original, "--csv", path, "--seq", 26)
    assert rc == 0 and result["metrics"]["pending"] == 1
    saved = path.read_bytes()
    assert saved == packet_csv(result)
    assert invoke("report", original, "--csv", path)[0] == 2
    assert path.read_bytes() == saved
    assert invoke("compare", original, original)[0] == 0
    changed = tmp_path / "second.json"
    changed.write_text(json.dumps(actual(sample("lan3.project.json"))), encoding="utf-8")
    assert invoke("compare", original, changed)[0] == 1
    assert invoke("compare", original, tmp_path / "missing.json")[0] == 2
