"""Exercise a data-only plan against real simulator runs and local HTTP/WS."""
from copy import deepcopy
import json
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest

from netsim import study
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.service import app, scenarios
from netsim.wire import WireError
from tests.core.test_service import get, loopback, read, session


def single(*rules):
    return dict(format="python-lab-study", version=1, name="交付", sweep=None, rules=list(rules))


def scenario():
    return dict(project=app.sample("lan3.project.json"), study=app.sample("lan3.study.json"))


def run(row):
    project = row["project"]
    return app.message("run.completed", f"test-{row['index']}", **simulate(project, load_programs(project)))


def test_catalog_and_derivation_follow_ids_and_never_change_the_original():
    body = scenario()
    project = body["project"]
    project["nodes"].reverse()
    project["links"].reverse()
    project["nodes"][0]["ports"].reverse()
    project["links"][-1]["id"] = "line_1"
    project["programs"][0]["source"] = "this is deliberately not python!"
    body["study"]["sweep"] = dict(variable="link.line_1.delayMs", values=[23, 0, 10])
    frozen = deepcopy(body)
    catalog = study.catalog(dict(project=project))
    assert catalog["maxRows"] == 12 and catalog["maxRules"] == 8
    assert len({v["id"] for v in catalog["variables"]}) == len(catalog["variables"])
    assert len({m["id"] for m in catalog["metrics"]}) == len(catalog["metrics"])
    assert "deliberately" not in str(catalog)
    assert all(m["description"] for m in catalog["metrics"])
    rows = study.plan(body)["rows"]
    assert [r["value"] for r in rows] == [23, 0, 10]
    for index, row in enumerate(rows):
        assert row["index"] == index
        expected = deepcopy(project)
        expected["links"][-1]["delayMs"] = row["value"]
        assert json.dumps(row["project"]) == json.dumps(expected)
    rows[0]["project"]["links"].clear()
    assert rows[1]["project"]["links"] and body == frozen


@pytest.mark.parametrize("variable,values", [
    ("flow.flow-B-A.df", [1, 0]), ("link.LC.up", [0, 1]),
    ("settings.periodMs", [1000, 4000]), ("port.A.eth0.mtu", [68, 1500]),
])
def test_each_group_changes_just_one_control_including_boolean_controls(variable, values):
    body = scenario()
    body["study"]["sweep"] = dict(variable=variable, values=values)

    def controls(project):
        return {v["id"]: v["current"] for v in study.catalog(dict(project=project))["variables"]}

    original = controls(body["project"])
    for row in study.plan(body)["rows"]:
        assert controls(row["project"]) == original | {variable: row["value"]}


@pytest.mark.parametrize("change,path", [
    (dict(sweep=dict(variable="nodes.0.source", values=[0, 1])), "/study/sweep/variable"),
    (dict(sweep=dict(variable="link.LA.delayMs", values=[100, -1])), "/study/sweep/values/1"),
    (dict(sweep=dict(variable="flow.flow-A-B.count", values=[2, 60])), "/study/sweep/values/1"),
    (dict(rules=[dict(metric="unknown", op="observe")]), "/study/rules/0/metric"),
    (dict(rules=[dict(metric="ripTx", op="observe", flowId="flow-A-B")]), "/study/rules/0/flowId"),
    (dict(rules=[dict(metric="sent", op="observe", nodeId="A")]), "/study/rules/0/nodeId"),
    (dict(rules=[dict(metric="lost", op="observe", flowId="flow-A-B", ordinal=2)]), "/study/rules/0/ordinal"),
])
def test_selection_and_target_errors_point_at_the_bad_control(change, path):
    body = scenario()
    body["study"].update(change)
    with pytest.raises(WireError) as error:
        study.plan(body)
    assert error.value.path == path


def test_later_invalid_combination_stops_the_whole_batch_even_within_individual_bounds():
    body = scenario()
    body["study"]["sweep"] = dict(variable="flow.flow-B-A.startMs", values=[0, 90000])
    body["project"]["flows"][0]["count"] = 2
    with pytest.raises(WireError, match="第 2 组"):
        study.plan(body)


def test_per_group_targets_scopes_evidence_and_failure():
    body = scenario()
    body["study"]["rules"][0]["expected"] = [2, 3, 2]
    times = []
    for i, row in enumerate(study.plan(body)["rows"]):
        message = run(row)
        review = study.evaluate(dict(body, index=i, message=message))
        assert review["status"] == ["pass", "fail", "pass"][i]
        assert review["runId"] == message["runId"] and review["build"] == message["payload"]["build"]
        delivered, lost, delay = review["results"]
        assert delivered["actual"] == 2 and delivered["expected"] == [2, 3, 2][i]
        assert lost["actual"] == 0 and lost["seq"] is None
        event = message["payload"]["events"][delay["seq"] - 1]
        assert event["kind"] == "DELIVER" and event["tMs"] == delay["tMs"]
        assert delay["status"] == "observed" and delay["expected"] is None
        times.append(delay["actual"])
    assert times == [24, 39, 64]


def test_unobservable_parameter_cannot_be_associated_with_another_row_or_old_result():
    body = scenario()
    body["study"]["sweep"] = dict(variable="settings.periodMs", values=[1000, 2000])
    rows = study.plan(body)["rows"]
    a, b = map(run, rows)
    assert a["payload"]["events"] == b["payload"]["events"]
    with pytest.raises(WireError, match="仿真输入"):
        study.evaluate(dict(body, index=1, message=a))
    del a["payload"]["inputDigest"]
    with pytest.raises(WireError, match="请重新运行"):
        study.evaluate(dict(body, index=0, message=a))
    for index in (-1, 2, None, False, "0"):
        with pytest.raises(WireError, match="组号"):
            study.evaluate(dict(body, index=index, message=b))


def test_read_only_legacy_judgment_and_tampered_metrics():
    body = dict(project=scenario()["project"], study=single(
        dict(metric="deliveryRate", op="==", expected=100),
        dict(metric="secondOffset", op="observe"),
        dict(metric="delivered", op="<", expected=1, flowId="flow-A-B", ordinal=1),
    ), index=0, message=app.sample("run.completed.json"))
    original = deepcopy(body)
    result = study.evaluate(body)
    assert [row["status"] for row in result["results"]] == ["pass", "missing", "fail"]
    assert result["status"] == "fail" and body == original
    body["message"]["payload"]["metrics"]["delivered"] = 1
    with pytest.raises(WireError):
        study.evaluate(body)
    body["message"] = app.sample("run.accepted.json")
    with pytest.raises(WireError, match="完整"):
        study.evaluate(body)


def test_zero_traffic_has_counts_but_no_rates_rtt_or_delay_and_cannot_pass_inequality():
    project = scenario()["project"]
    project["flows"] = []
    message = run(dict(project=project, index=0))
    rules = [dict(metric="sent", op="==", expected=0)] + [
        dict(metric=name, op="!=", expected=1) for name in
        ("deliveryRate", "meanDelayMs", "dnsRttMs", "echoRttMs", "secondOffset", "maxQueueMs")
    ]
    body = dict(project=project, study=single(*rules), index=0, message=message)
    result = study.evaluate(body)
    assert result["status"] == "missing" and result["results"][0]["status"] == "pass"
    for r in result["results"][1:]:
        assert r["status"] == "missing" and r["actual"] is r["seq"] is r["tMs"] is None
    assert study.evaluate(dict(body, study=single(dict(metric="sent", op="observe"))))["status"] == "observed"


def test_all_catalog_metrics_resolve_and_no_sample_is_not_a_passing_assertion():
    body = scenario()
    metrics = study.catalog(dict(project=body["project"]))["metrics"]
    message = run(dict(project=body["project"], index=0))
    for start in range(0, len(metrics), 8):
        rules = [dict(metric=item["id"], op="observe") for item in metrics[start:start+8]]
        result = study.evaluate(dict(body, study=single(*rules), index=0, message=message))
        for r in result["results"]:
            assert r["status"] == ("missing" if r["actual"] is None else "observed")
            if r["seq"] is not None:
                assert message["payload"]["events"][r["seq"] - 1]["tMs"] == r["tMs"]


def test_unrecorded_builtin_udp_is_not_proof_that_the_receiver_accepted_nothing():
    review = study.evaluate(dict(
        project=scenario()["project"], index=0, message=app.sample("run.completed.json"),
        study=single(dict(metric="udpAccepted", nodeId="A", flowId="flow-B-A", op="==", expected=0))))
    assert review["status"] == "missing"
    assert review["results"][0]["actual"] is None and "未采集" in review["results"][0]["note"]


@pytest.mark.parametrize("kind,metric", [("echo", "echoReturned"), ("dns", "dnsReturned")])
def test_application_results_are_local_to_the_requesting_host(kind, metric):
    from netsim.study.measures import measure

    flows = {"f": dict(source="H1", target="H2", traffic={"kind": kind})}
    payload = dict(events=[], metrics=dict(packets=[dict(flowId="f", traceId="p")]))
    def at(node):
        return measure(dict(metric=metric, nodeId=node), payload, flows, {})[0]
    assert at("H1") == 0  # A request was sent without a return.
    assert at("H2") is None and at("R1") is None  # Neither sent this request.


def post(operation, data, origin=None, media="application/json"):
    request = Request(app.ORIGIN + "/api/v1/study/" + operation,
                      data=data if isinstance(data, bytes) else json.dumps(data).encode(),
                      headers={"Origin": origin or app.ORIGIN, "Content-Type": media})
    with build_opener(ProxyHandler({})).open(request, timeout=15) as response:
        assert "no-store" in response.headers["Cache-Control"]
        return json.load(response)


def test_service_only_lists_ready_local_studies_and_runs_through_normal_session(tmp_path, monkeypatch):
    body = scenario()
    (tmp_path / "studies").mkdir()
    (tmp_path / "abc.project.json").write_text(json.dumps(body["project"]), "utf-8")
    (tmp_path / "studies/abc.study.json").write_text(json.dumps(body["study"]), "utf-8")
    (tmp_path / "studies/missing.study.json").write_text(json.dumps(body["study"]), "utf-8")
    (tmp_path / "studies/bad.study.json").write_text("{}", "utf-8")
    monkeypatch.setattr(scenarios, "directory", lambda: tmp_path)
    with loopback(trusted_local=True), session() as ws:
        assert get("/api/v1/studies") == [dict(id="abc", name=body["study"]["name"], scenario="abc.project.json")]
        assert get("/api/v1/studies/abc") == body["study"]
        with pytest.raises(HTTPError) as bad:
            get("/api/v1/studies/missing")
        assert bad.value.code == 404
        assert post("catalog", dict(project=body["project"]))["maxRules"] == 8
        rows = post("plan", body)["rows"]
        assert get("/api/v1/health")["status"] == "ready"
        for row in rows:
            key = "trial-" + str(row["index"])
            ws.send(json.dumps(app.message("run.start", key, project=row["project"], trusted=True)))
            assert read(ws)["type"] == "run.accepted"
            message = read(ws, timeout=18)
            assert message["type"] == "run.completed"
            review = post("evaluate", dict(body, index=row["index"], message=message))
            assert review["runId"] == key and review["status"] == "pass"


def test_service_rejects_incorrect_plan_inputs_even_in_preview_mode():
    with loopback():
        for body, kwargs, code in (
            (b'{"project":{},"project":{}}', {}, 422),
            (scenario() | {"trusted": True}, {}, 422),
            (scenario(), {"origin": "https://example.invalid"}, 403),
            (scenario(), {"media": "text/plain"}, 415),
            (b" " * 1_100_000, {}, 413),
        ):
            with pytest.raises(HTTPError) as error:
                post("plan", body, **kwargs)
            assert error.value.code == code
