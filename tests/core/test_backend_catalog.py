"""Validate the published editor metadata against the same runtime used for playback."""
from copy import deepcopy
import json

import pytest

from netsim.api import protocol_catalog
from netsim.service import files, planning
from netsim.service.calls import calls
from netsim.service.observations import observe
from netsim.service.reporting import report_data
from netsim.wire import WireError, validate_message
from netsim.wire import release
from netsim.wire.extensions import interface
from netsim.wire.lab import CATALOG
from tests.core.lab_cases import cases
from tests.core.test_explicit import campus
from tests.core.test_lab import rows
from tests.core.test_observations import pair
from tests.core.test_service import get, loopback


def test_catalog_contains_the_published_apis_and_detached_literal_metadata():
    with loopback(False):
        catalog = get("/api/v2/catalog")
    api = catalog["interfaces"]
    assert api["builtin"] == protocol_catalog()["protocols"]
    assert {(role["protocol"], role["role"]) for role in api["programRoles"]} == {
        ("bridge", "forward"), ("rip", "receive")}
    assert set(api["builtin"]) | set(api["extensions"]) == set(CATALOG)
    assert {c["callback"] for c in api["callbacks"]} == {"on_send", "on_receive", "on_timer"}
    assert api["actions"]["wait"] == ["key", "delay"]
    assert api["ranges"]["i16"] == dict(min=-32768, max=32767)
    for key, item in api["extensions"].items():
        ref = release.reference(key)
        assert item["available"] and item["lower"] == ref.lower
        spec = interface(ref.programs[0].source).model_dump()
        assert {k: item[k] for k in spec} == spec
    assert "class Program" not in json.dumps(catalog)
    assert set(catalog["meters"]) == set().union(*catalog["readings"]["compatible"].values())
    client = planning.catalog()
    client["protocols"].clear()
    client["interfaces"]["callbacks"][0]["inputs"].clear()
    client["readings"]["compatible"]["number"].clear()
    assert json.loads(json.dumps(planning.catalog())) == catalog


def test_missing_protocol_pack_does_not_hide_core_contracts(monkeypatch):
    def unavailable(key):
        raise WireError("/extensions", "缺少协议目录")
    monkeypatch.setattr(release, "reference", unavailable)
    api = planning.catalog()["interfaces"]
    assert api["builtin"]["bridge"] and len(api["extensions"]) == 6
    assert all(row == dict(available=False, reason="缺少协议目录") for row in api["extensions"].values())


def test_rip_cost_is_actual_explicit_metadata_and_is_never_backfilled():
    p = campus()
    p["settings"].update(captureInputs=False, captureBuiltins=False)
    body = pair(p)
    data = observe(body)
    first = rows(body["message"]["payload"], "RIP_RX")[0]
    readings = {r["key"]: r for r in data["readings"] if r["seq"] == first["seq"]}
    assert readings["RIP_RX.interfaceCost"]["value"] == 1
    assert "RIP_RX.decisionMetric" not in readings
    first["data"]["entries"][0]["candidate"] = 15
    with pytest.raises(WireError, match="接口代价"):
        validate_message(body["message"])
    del p["runtime"]
    assert not any(r["key"] == "RIP_RX.interfaceCost" for r in observe(pair(p))["readings"])


@pytest.mark.parametrize("key,original", list(cases()), ids=[name for name, _ in cases()])
def test_capture_matrix_and_actual_readings_match_published_units(key, original):
    catalog = planning.catalog()["readings"]
    fields = catalog["fields"]
    p = deepcopy(original)
    p["runtime"] = dict(addressing="explicit")
    for inputs, builtins in [(False, False), (True, False), (True, True)]:
        p["settings"].update(captureInputs=inputs, captureBuiltins=builtins)
        request = dict(snapshot=files.migrate(p), planId="current")
        prepared = planning.prepare(request)
        body = pair(p)
        assert prepared["inputDigest"] == body["message"]["payload"]["inputDigest"]
        report = report_data(body)
        view = observe(body)
        assert report["seq"] == view["cursor"]["seq"]
        assert view["capture"]["inputs"] == inputs and view["capture"]["builtins"] == builtins
        for metric in ("sent", "delivered", "lost", "unfinished", "fragments"):
            assert report["metrics"][metric] == report["totals"][metric]
        for row in view["readings"]:
            if row["key"].startswith("reading."):
                assert inputs and row["source"] == "program"
                continue
            spec = fields.get(row["key"]) or fields["*." + row["key"].split(".")[-1]]
            assert (row["name"], row["unit"], row["source"]) == (spec["name"], spec["unit"], spec["source"])
            assert catalog["compatible"][spec["type"]] == row["meters"]
    p["settings"].update(captureInputs=False, captureBuiltins=True)
    with pytest.raises(WireError, match="同时记录协议输入"):
        files.migrate(p)


def test_dynamic_stops_reach_every_observed_platform_role():
    seen = set()
    for _, p in cases():
        p["runtime"] = dict(addressing="explicit")
        p["settings"].update(captureInputs=True, captureBuiltins=True)
        types = {n["id"]: n["type"] for n in p["nodes"]}
        for call in calls(pair(p))["calls"]:
            node, protocol = call["nodeId"], call["protocol"]
            role = types[node], protocol, call["role"]
            if role in seen:
                continue
            seen.add(role)
            command = dict(kind="protocol", nodeId=node, tMs=0, protocol=protocol, enabled=False)
            request = dict(snapshot=files.migrate(p), planId="current", temporary=dict(controls=[command]))
            stopped = pair(planning.prepare(request)["project"])
            assert not any(r["nodeId"] == node and r["protocol"] == protocol for r in calls(stopped)["calls"])
            blocked = rows(stopped["message"]["payload"], "PROTOCOL_OFF")
            assert any(r["nodeId"] == node and r["data"]["protocol"] == protocol for r in blocked)
    assert {role[1] for role in seen} == set(CATALOG)
