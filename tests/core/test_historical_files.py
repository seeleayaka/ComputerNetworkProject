"""Open old evidence without silently changing its meaning or running any code."""
from copy import deepcopy
from hashlib import sha256
import json

import pytest

from netsim.service import files, planning
from netsim.service.comparison import compare
from netsim.service.observations import observe
from netsim.wire import WireError
from netsim.wire.calls import computation_inputs
from tests.core.test_lab import lab
from tests.core.test_observations import pair
from tests.core.test_service import loopback
from tests.core.test_workspace import archive, example, post


def old(p):
    return dict(format="python-lab-replay", version=1, **pair(p))


def annotated(p):
    data = computation_inputs(p)
    data["objective"] = p.get("objective")
    return sha256(json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@pytest.mark.parametrize("focus", [None, dict(layer="link", question="首次泛洪从哪个端口发出")])
def test_intermediate_annotation_digest_never_grants_current_comparison(focus):
    p = lab()
    if focus:
        p["objective"] = focus
    history = old(p)
    message = history["message"]
    normal = deepcopy(history)
    message["payload"]["inputDigest"] = annotated(p)
    saved = deepcopy(history)
    view = files.open_file(dict(file=history))
    assert view["message"] == message and view["readOnly"] and not view["canRecompute"]
    assert "标注" in view["warnings"][0] and not view["verifiedInput"]
    assert not observe(dict(project=p, message=message))["verifiedInput"]
    compared = compare(dict(left=history, right=normal))
    assert not compared["verifiedInputs"] and not compared["singleVariable"] and not compared["canSkipPrefix"]
    assert history == saved
    current = archive(dict(snapshot=files.migrate(p), planId="current"))
    current["message"]["payload"]["inputDigest"] = annotated(p)
    with pytest.raises(WireError, match="摘要"):
        files.open_file(dict(file=current))
    message["payload"]["inputDigest"] = "1" * 64
    with pytest.raises(WireError, match="摘要"):
        files.open_file(dict(file=history))


def test_all_schedules_checked_without_changing_the_selected_or_broken_ones():
    snap = files.migrate(lab())
    valid = snap["plans"][0]
    missing = dict(deepcopy(valid), id="other", name="旧端口")
    missing["inputs"][0]["portId"] = "gone"
    binding = dict(deepcopy(valid), id="version", name="缺失版本", devices={"S1": dict(bindings={"bridge": "missing"})})
    snap["plans"].extend([missing, binding])
    before = deepcopy(snap)
    view = files.open_file({"file": snap})
    assert view["snapshot"] == before == snap
    good, absent, bad = view["planChecks"]
    assert good["ready"] and good["planId"] == "current"
    assert not absent["ready"] and absent["path"].startswith("/lab/inputs/0")
    assert not bad["ready"] and bad["path"].endswith("/bindings/bridge")
    assert not view["readOnly"] and len(view["warnings"]) == 2
    assert planning.prepare(dict(snapshot=snap, planId="current"))
    with pytest.raises(WireError):
        planning.prepare(dict(snapshot=snap, planId="other"))


def test_missing_historical_binding_retains_file_but_does_not_pair_sources():
    p = lab()
    file = old(p)
    p["programs"].clear()
    view = files.open_file(dict(file=file))
    assert view["message"] == file["message"] and not view["canRecompute"] and not view["verifiedInput"]
    assert view["unpairedProject"] == p and "project" not in view
    assert observe(dict(message=view["message"]))["counts"]["SWITCH"] == 3
    assert not compare(dict(left=file, right=file))["inputsKnown"]
    p["nodes"][-1]["protocolRoles"] = dict(bridge=dict(forward="missing"))
    opened = files.open_file(dict(file=p))
    assert opened["readOnly"] and opened["warnings"] and opened["snapshot"]["plans"][0]["inputs"]
    assert files.open_file(dict(file=opened["snapshot"]))["readOnly"]
    with pytest.raises(WireError):
        planning.prepare(dict(snapshot=opened["snapshot"], planId="current"))
    file["message"]["payload"]["events"][0]["seq"] = 3
    with pytest.raises(WireError):
        files.open_file(dict(file=file))
    p["nodes"][-1]["protocolRoles"] = dict(bridge=dict(forward=[]))
    with pytest.raises(WireError):
        files.open_file(dict(file=p))


def test_long_v1_link_schedule_is_preserved_across_snapshot_and_record():
    p = planning.prepare(example())["project"]
    p.pop("runtime")
    p["actions"] = [dict(linkId="L", up=bool(i % 2), tMs=100 + i) for i in range(513)]
    before = deepcopy(p)
    legacy = old(p)
    snapshot = files.open_file(dict(file=p))["snapshot"]
    assert files.open_file(dict(file=snapshot))["planChecks"][0]["ready"]
    req = dict(snapshot=snapshot, planId="current")
    prepared = planning.prepare(req)
    assert prepared["project"]["actions"] == before["actions"]
    assert prepared["inputDigest"] == legacy["message"]["payload"]["inputDigest"]
    record = archive(req)
    opened = files.open_file(dict(file=record))
    assert opened["message"]["payload"] == legacy["message"]["payload"]
    assert sum(e["kind"] == "LINK" for e in opened["message"]["payload"]["events"]) == 513
    assert p == before
    with pytest.raises(WireError, match="512"):
        planning.prepare(dict(req, temporary=dict(actions=p["actions"])))


def test_read_only_open_never_evaluates_sources_or_requires_a_session():
    p = lab()
    p["programs"][0]["source"] = 'raise RuntimeError("unexpected execution")'
    saved = files.migrate(p)
    with loopback(False):
        result = post("files/open", dict(file=saved))
        assert result["snapshot"] == saved and result["planChecks"][0]["ready"]
        assert post("prepare", dict(snapshot=saved, planId="current"))["sourceDigests"]
