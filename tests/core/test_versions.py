"""Version exchange and deployment never execute source or mutate the original snapshot."""
from copy import deepcopy

import pytest

from netsim.runner.provider import local_provider
from netsim.service import files, planning, versions
from netsim.wire import WireError
from tests.core.lab_cases import cases
from tests.core.test_controls import with_commands
from tests.core.test_custom_lan import FLOOD
from tests.core.test_explicit import campus
from tests.core.test_lab import lab, rows
from tests.core.test_protocol_chain import marker, steps
from tests.core.test_service import loopback, session
from tests.core.test_workspace import archive, capture, post, run_live


def rip_version(snapshot):
    key = next(p["id"] for p in snapshot["project"]["programs"] if p["slot"] == "rip")
    return versions.export_version(dict(snapshot=snapshot, programId=key))


def changed_source(snapshot, source, name="edited"):
    lib = rip_version(snapshot)
    program, = lib["programs"]
    program.update(source=source, revision=2)
    return dict(snapshot=snapshot, library=lib, programId=program["id"], asId=name)


def select(snapshot, *nodes, version="edited"):
    assignments = [dict(nodeId=node, protocol="rip", role="receive", programId=version) for node in nodes]
    return versions.apply_versions(dict(snapshot=snapshot, assignments=assignments))


def test_import_is_inert_and_conflict_requires_a_separate_identity(tmp_path):
    path = tmp_path / "must-not-exist"
    snapshot = files.migrate(campus())
    saved = deepcopy(snapshot)
    request = changed_source(snapshot, f"from pathlib import Path\nPath({str(path)!r}).touch()")
    with pytest.raises(WireError, match="同名异码"):
        versions.import_version(dict(request, asId=request["programId"]))
    item = versions.import_version(request)
    assert item["added"] and not item["deployed"] and item["programId"] == "edited"
    imported = item["snapshot"]
    assert not versions.import_version(dict(request, snapshot=imported))["added"]
    assert snapshot == saved and imported["project"]["nodes"] == snapshot["project"]["nodes"]
    assert files.open_file({"file": imported})["snapshot"] == imported
    assert all(row["programId"] != "edited" for row in planning.prepare(dict(snapshot=imported))["bindings"])
    select(imported, "R1")
    assert not path.exists()


def test_only_requested_device_changes_old_record_remains_independently_readable():
    request = with_commands(campus())
    old = archive(request)
    snapshot = request["snapshot"]
    source = rip_version(snapshot)["programs"][0]["source"]
    imported = versions.import_version(changed_source(snapshot, source + "\n"))["snapshot"]
    result = select(imported, "R1")
    touched = [row for row in result["after"] if row not in result["before"]]
    assert [(row["nodeId"], row["programId"]) for row in touched] == [("R1", "edited")]
    applied = result["snapshot"]
    assert applied["project"]["nodes"][3] == snapshot["project"]["nodes"][3]
    new = archive(dict(request, snapshot=applied))
    assert new["message"]["payload"]["inputDigest"] != old["message"]["payload"]["inputDigest"]
    assert files.open_file(dict(file=old))["project"] == planning.prepare(request)["project"]
    for record, first in ((new, "edited"), (old, "rip-example-v1")):
        decisions = rows(record["message"]["payload"], "RIP_RX")
        assert {entry["programId"] for e in decisions if e["nodeId"] == "R1" for entry in e["data"]["entries"]} == {first}
        assert {entry["programId"] for e in decisions if e["nodeId"] == "R2" for entry in e["data"]["entries"]} == {"rip-example-v1"}
    off = select(applied, "R1", version=None)
    assert next(row for row in off["after"] if row["nodeId"] == "R1" and row["protocol"] == "rip"
                and row["role"] == "receive")["mode"] == "disabled"
    inherit = dict(nodeId="R1", protocol="rip", role="receive", inherit=True)
    restored = versions.apply_versions(dict(snapshot=off["snapshot"], assignments=[inherit]))
    assert restored["after"] == result["before"]


def test_same_version_shares_functions_locally_and_never_across_routers_or_runs():
    request = with_commands(campus())
    shared = """class Program:
    def on_advertise(self, egress, neighbor_ip, routes, now_ms):
        self.advertised = getattr(self, 'advertised', 0) + 1
        return dict(action='skip', entries=[], reason='quiet')
    def on_entry(self, ingress, neighbor_ip, entry, current, now_ms):
        self.received = getattr(self, 'received', 0) + 1
        return dict(action='ignore', metric=None, reason=f'{self.advertised}/{self.received}')
"""
    imported = versions.import_version(changed_source(request["snapshot"], shared))
    assignments = [dict(nodeId=node, protocol="rip", role=role, programId="edited")
                   for node in ("R2", "R3") for role in ("send", "receive")]
    result = versions.apply_versions(dict(snapshot=imported["snapshot"], assignments=assignments))
    request["snapshot"] = result["snapshot"]
    first = capture(request)
    assert first == capture(request)
    for node in ("R2", "R3"):
        decisions = [entry["reason"] for e in rows(first["payload"], "RIP_RX") if e["nodeId"] == node
                     for entry in e["data"]["entries"]]
        assert decisions[0] == "2/1" and decisions[1] == "4/2"


def test_named_standalone_instance_shares_callbacks_and_isolates_other_named_scopes():
    example = marker()
    program = example["protocols"]["programs"][-1]
    program["source"] = """class Program:
    def on_encode(self, payload, now_ms):
        self.sent = payload
        return dict(action='send', raw=b'X'+payload, reason='sent')
    def on_decode(self, raw, now_ms):
        return dict(action='accept', payload=raw[1:], reason='mine' if hasattr(self, 'sent') else 'other')
"""
    send, receive, _ = example["steps"]
    example["steps"] = [dict(send, instance="PC"), dict(receive, instance="PC"),
                        dict(receive, id="other", instance="Peer")]
    assert [row["result"]["reason"] for row in steps(example)] == ["sent", "mine", "other"]


def test_extension_transfer_keeps_published_contract_and_active_defaults():
    request = with_commands(dict(cases())["19-temperature"])
    s = request["snapshot"]
    export = versions.export_version(dict(snapshot=s, programId="temperature-v1"))
    assert files.open_file({"file": export})["kind"] == "library"
    args = dict(snapshot=s, programId="temperature-v1", asId="temperature-duplicate", library=export)
    imported = versions.import_version(args)["snapshot"]
    installed = imported["project"]["extensions"][0]
    assert installed["send"] == installed["receive"] == "temperature-v1"
    item = dict(nodeId="West", protocol="temperature", role="receive", programId="temperature-duplicate")
    target = versions.apply_versions(dict(snapshot=imported, assignments=[item]))["snapshot"]
    result = capture(dict(request, snapshot=target))["payload"]
    assert [(e["nodeId"], e["data"]["programId"]) for e in rows(result, "EXTENSION")] == [
        ("East", "temperature-v1"), ("West", "temperature-duplicate")]
    program = export["extensions"][0]["programs"][0]
    program["source"] = program["source"].replace('"celsius"', '"fake"')
    with pytest.raises(WireError, match="已发布"):
        versions.import_version(args)


def test_plan_import_validates_named_port_peer_and_is_order_independent():
    source = files.migrate(lab())
    target = dict(deepcopy(source), plans=[])
    args = dict(snapshot=target, source=source, planId="current")
    a, b, _ = target["project"]["links"]
    a["a"], a["b"] = a["b"], a["a"]
    assert files.import_plan(args)["snapshot"]["plans"] == source["plans"]
    a["a"], b["b"] = b["b"], a["a"]
    with pytest.raises(WireError, match="端点"):
        files.import_plan(args)
    assert not target["plans"]


def test_plan_preview_locates_different_inherited_versions_without_replacing_them():
    source = files.migrate(lab())
    target = dict(deepcopy(source), plans=[])
    target["project"]["programs"] = [FLOOD]
    target["project"]["nodes"][-1]["bindings"] = dict(bridge="flood")
    original = deepcopy(target)
    args = dict(snapshot=target, source=source, planId="current")
    with loopback(False):
        preview = post("plans/import", args)
    assert preview["snapshot"]["project"] == target["project"] and target == original
    change, = preview["bindingChanges"]
    assert (change["nodeId"], change["protocol"], change["role"]) == ("S1", "bridge", "forward")
    assert change["missingVersion"] == change["source"]["programId"] == "bridge-learn-v1"
    assert change["target"] == dict(mode="program", programId="flood")
    assert any("bridge-learn-v1" in warning for warning in preview["warnings"])
    target["project"]["programs"].extend(deepcopy(source["project"]["programs"]))
    available, = files.import_plan(args)["bindingChanges"]
    assert available == dict(change, missingVersion=None)
    target["project"]["nodes"][-1]["bindings"]["bridge"] = "bridge-learn-v1"
    assert not files.import_plan(args)["bindingChanges"]


@pytest.mark.parametrize("change", [dict(revision=2), dict(name="同编号不同说明")])
def test_plan_and_version_import_agree_on_revision_identity(change):
    source = files.migrate(lab())
    target = dict(deepcopy(source), plans=[])
    entry = target["project"]["programs"][0]
    entry.update(change)
    original = deepcopy(target)
    with pytest.raises(WireError, match="修订"):
        files.import_plan(dict(snapshot=target, source=source, planId="current"))
    lib = versions.export_version(dict(snapshot=source, programId=entry["id"]))
    with pytest.raises(WireError, match="修订"):
        versions.import_version(dict(snapshot=target, library=lib, programId=entry["id"]))
    assert target == original


@pytest.mark.parametrize("bad", [dict(nodeId="missing"), dict(programId="unknown"), dict(role="forward"),
                                  dict(inherit=True), dict(nodeId="PC-A"), dict(programId="bridge-learn-v1")])
def test_invalid_application_is_atomic(bad):
    snapshot = files.migrate(campus())
    original = deepcopy(snapshot)
    item = dict(nodeId="R1", protocol="rip", role="receive", programId=None)
    with pytest.raises(WireError):
        versions.apply_versions(dict(snapshot=snapshot, assignments=[item, dict(item, nodeId="R2") | bad]))
    assert original == snapshot


def test_live_save_then_deploy_only_on_explicit_selection():
    request = with_commands(campus())
    with loopback(True, local_provider()), session() as ws:
        snapshot = request["snapshot"]
        lib = post("versions/export", dict(snapshot=snapshot, programId="rip-example-v1"))
        edited = post("versions/import", dict(snapshot=snapshot, library=lib, programId="rip-example-v1", asId="edited"))
        assert not edited["deployed"]
        assignments = [dict(nodeId="R1", protocol="rip", role="receive", programId="edited")]
        result = post("versions/apply", dict(snapshot=edited["snapshot"], assignments=assignments))
        info = post("prepare", dict(request, snapshot=result["snapshot"]))
        completed = run_live(ws, "versions", info["project"])
        assert "edited" in completed["payload"]["sourceDigests"]
