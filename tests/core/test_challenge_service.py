"""A challenge may change one configured input, never the marking conditions."""
from copy import deepcopy
import json
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest

from netsim.service import app, challenges, scenarios
from netsim.wire import WireError
from tests.core.test_service import get, loopback


@pytest.fixture
def exercise(tmp_path):
    (tmp_path / "studies").mkdir()
    (tmp_path / "challenges").mkdir()
    real = app.sample("lan3.project.json")
    study = app.sample("lan3.study.json")
    card = dict(format="python-lab-challenge", version=1, name="检查接口", level="入门",
                summary="把主机接口 MTU 恢复为规定值", hints=["查看端口", "观察 A", "恢复到 1500 B"],
                studyId="lan", fault=dict(field="mtu", nodeId="A", portId="eth0", value=900))
    for key, item in (("lan.project", real), ("studies/lan.study", study), ("challenges/nic.challenge", card)):
        (tmp_path / f"{key}.json").write_text(json.dumps(item), "utf-8")
    return tmp_path, real, study, card


def test_only_target_can_change_and_layout_does_not_affect_submission(exercise):
    root, real, correct, _ = exercise
    public = list(challenges.presets(root))
    assert len(public) == 1
    assert set(public[0][0]) == {"id", "name", "level", "summary", "studyId"}
    broken = challenges.load(root, "nic")
    assert "fault" not in broken and len(broken["hints"]) == 3
    p = broken["project"]
    assert p["nodes"][0]["ports"][0]["mtu"] == 900
    original = deepcopy(p)
    reply = challenges.check(root, "nic", dict(project=p))
    assert reply["eligible"] and not reply["repaired"] and reply["study"] == correct
    assert original == p
    p["nodes"][0]["ports"][0]["mtu"] = 1300
    assert not challenges.check(root, "nic", dict(project=p))["repaired"]
    p["nodes"][0]["ports"][0]["mtu"] = 1500
    assert p == real
    p["settings"].update(captureInputs=True, captureBuiltins=True)
    p["nodes"].reverse()
    p["nodes"][0]["x"] += 10
    assert challenges.check(root, "nic", dict(project=p))["repaired"]
    p["programs"][0]["source"] += "\n# other program"
    reply = challenges.check(root, "nic", dict(project=p))
    assert not reply["eligible"] and not reply["repaired"]
    assert challenges.load(root, "nic")["project"] == original


@pytest.mark.parametrize("invalid", [
    {"studyId": "../lan"}, {"studyId": "missing"}, {"name": ""}, {"hints": ["secret"]},
    {"fault": {"field": "source", "programId": "A", "value": "pass"}},
    {"fault": {"field": "mtu", "nodeId": "A", "portId": "eth0", "value": 1500}},
    {"fault": {"field": "mtu", "nodeId": "A", "portId": "eth0", "value": 9999}},
    {"fault": {"field": "mtu", "nodeId": "B", "portId": "bad", "value": 600}},
])
def test_invalid_local_exercises_are_not_advertised(exercise, invalid):
    root, _, _, card = exercise
    (root / "challenges/bad.challenge.json").write_text(json.dumps(card | invalid), "utf-8")
    (root / "challenges/01-nic.challenge.json").write_text(json.dumps(card), "utf-8")
    assert [entry["id"] for entry, _ in challenges.presets(root)] == ["nic"]
    with pytest.raises(WireError):
        challenges.load(root, "bad")
    with pytest.raises(WireError):
        challenges.load(root, "../nic")


def test_endpoint_uses_installed_rules_and_does_not_run_code(exercise, monkeypatch):
    root, real, _, _ = exercise
    monkeypatch.setattr(scenarios, "directory", lambda: root)

    def post(body):
        request = Request(app.ORIGIN + "/api/v1/challenges/nic/check", data=json.dumps(body).encode(),
                          headers={"Origin": app.ORIGIN, "Content-Type": "application/json"})
        with build_opener(ProxyHandler({})).open(request, timeout=10) as response:
            return json.load(response)

    with loopback():
        assert get("/api/v1/challenges")[0]["id"] == "nic"
        broken = get("/api/v1/challenges/nic")["project"]
        assert not post(dict(project=broken))["repaired"]
        assert post(dict(project=real))["repaired"]
        with pytest.raises(HTTPError) as err:
            post(dict(project=real, study={"rules": []}))
        assert err.value.code == 422
        with pytest.raises(HTTPError) as err:
            get("/api/v1/challenges/not-found")
        assert err.value.code == 404
        assert get("/api/v1/health")["status"] == "ready"
