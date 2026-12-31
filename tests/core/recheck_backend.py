"""Exercise all v2 endpoints on either a loopback test server or a reviewed Windows build."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError

from netsim.service import app
from netsim.service.observations import observe
from tests.core.lab_cases import cases
from tests.core.recheck_service import desktop
from tests.core.test_device_endpoints import traffic
from tests.core.test_explicit import campus
from tests.core.test_lab import lab, rows, run
from tests.core.test_service import get, read, session
from tests.core.test_workspace import example, post, run_live


def _run(ws, request, key):
    info = post("prepare", request)
    msg = run_live(ws, key, info["project"])
    assert msg["payload"]["inputDigest"] == info["inputDigest"]
    return dict(project=info["project"], message=msg)


def _save(request, result, label):
    record = post("files/record", dict(request=request, message=result["message"], name=label))
    opened = post("files/open", dict(file=record))
    assert opened["readOnly"] and opened["canRecompute"]
    assert opened["project"] == result["project"] and opened["message"] == result["message"]
    return record


def first_frame():
    catalog = get("/api/v2/catalog")
    assert len(catalog["protocols"]) == 16 and len(catalog["meters"]) == 8
    assert all(item["available"] for item in catalog["interfaces"]["extensions"].values())
    assert get("/contracts/v2/frame.prepare.json") == example()
    p = dict(lab(), runtime=dict(addressing="explicit"))
    physical = post("files/topology", dict(project=p))
    bare = post("files/open", dict(file=physical))["snapshot"]
    assert not bare["plans"] and not bare["project"].get("programs")
    standard = get("/api/v1/protocols/standard")
    forward = standard["roles"]["bridge"]["forward"]
    install = post("versions/import", dict(snapshot=bare, library=standard, programId=forward))
    assignment = dict(nodeId="S1", protocol="bridge", role="forward", programId=forward)
    ready = post("versions/apply", dict(snapshot=install["snapshot"], assignments=[assignment]))
    assert dict(protocol="bridge", role="forward") in catalog["interfaces"]["programRoles"]
    assert dict(assignment, programId=None, mode="unbound") in ready["before"]
    assert dict(assignment, mode="program") in ready["after"]
    source = post("files/open", dict(file=p))["snapshot"]
    preview = post("plans/import", dict(snapshot=ready["snapshot"], source=source, planId="current"))
    assert preview["bindingChanges"][0]["target"]["programId"] == forward
    snapshot = preview["snapshot"]
    assert post("files/open", dict(file=snapshot))["planChecks"][0]["ready"]
    req = dict(snapshot=snapshot, planId="current")
    with session() as ws:
        actual = _run(ws, req, "three")
        result = actual["message"]["payload"]
        assert [e["data"]["outputs"] for e in rows(result, "SWITCH")] == [["p2", "p3"], ["p1"], ["p2"]]
        assert not any(port["ip"] for n in result["initial"]["nodes"].values() for port in n["ports"].values())
        event = rows(result, "SWITCH")[0]
        seq = event["seq"]
        before, after = [post("observe", dict(actual, seq=s)) for s in (seq - 1, seq)]
        assert before["cursor"]["tMs"] == after["cursor"]["tMs"]
        assert not before["state"]["nodes"]["S1"]["fdb"] and after["state"]["nodes"]["S1"]["fdb"]
        detail = post("calls", dict(actual, seq=seq))
        assert detail["origin"]["nodeId"] == "S1" and "trusted" not in detail["payload"]
        ws.send(json.dumps(app.message(detail["trialType"], "trial", **detail["payload"], trusted=True)))
        assert read(ws)["type"] == "run.accepted"
        trial = read(ws, 20)
        assert trial["type"] == "protocol.chain.completed"
        assert trial["payload"]["steps"][0]["result"] == detail["outputs"]
        free_report = post("report", actual)
        exercise = deepcopy(ready["snapshot"])
        exercise["project"]["objective"] = dict(layer="link", question="观察首次泛洪")
        practice = dict(snapshot=exercise, temporary=dict(inputs=p["lab"]["inputs"][:1]))
        step = _run(ws, practice, "exercise")
        assert post("report", step)["totals"]["nativeOutputs"] == 1
        assert post("report", actual) == free_report and free_report["totals"]["nativeOutputs"] == 3
        assert not free_report["conditions"]["objective"] and post("observe", dict(actual, seq=seq)) == after
        record = _save(req, actual, "三帧学习")
        key = detail["origin"]["programId"]
        library = post("versions/export", dict(snapshot=snapshot, programId=key))
        library["programs"][0]["source"] += "\n"
        imported = post("versions/import", dict(snapshot=snapshot, library=library, programId=key, asId="copy"))
        assert not imported["deployed"] and imported["sourceDigest"] != detail["origin"]["sourceDigest"]
        assignments = [dict(nodeId="S1", protocol="bridge", role="forward", programId="copy")]
        applied = post("versions/apply", dict(snapshot=imported["snapshot"], assignments=assignments))
        edited = post("prepare", dict(req, snapshot=applied["snapshot"]))
        assert any(b["nodeId"] == "S1" and b["programId"] == "copy" for b in edited["bindings"])
    with session() as ws:
        assert get("/api/v1/health")["status"] == "ready"
        refusal = dict(v=1, type="run.start", runId="decline", payload=dict(project=edited["project"], trusted=False))
        ws.send(json.dumps(refusal))
        assert read(ws)["payload"]["code"] == "UNTRUSTED"
        assert post("files/open", dict(file=record))["message"] == actual["message"]
        assert post("observe", dict(actual, seq=seq)) == after
    return dict(events=len(result["events"]), switchSeq=seq, learned=len(after["state"]["nodes"]["S1"]["fdb"]))


def routing():
    p = traffic("PC-A", "PC-B", None, None)
    p["flows"][0].update(count=5, intervalMs=1000)
    snapshot = post("files/open", dict(file=p))["snapshot"]
    normal, = snapshot["plans"]
    idle = dict(id="idle", name="仅路由", lab=campus()["lab"])
    down = dict(kind="link", linkId="L23", up=False, tMs=200, when=dict(event="DELIVER", nth=1))
    up = dict(kind="link", linkId="L23", up=True, tMs=3500)
    failure = dict(normal, id="fault", name="断开并恢复", controls=[down, up])
    snapshot["plans"].extend([idle, failure])
    original = deepcopy(snapshot)
    opened = post("files/open", dict(file=snapshot))
    assert len(opened["planChecks"]) == 3 and all(plan["ready"] for plan in opened["planChecks"])
    req = dict(snapshot=snapshot, planId="fault")
    variable = "device.R2.rip.periodMs"
    periods, records, amounts = [], [], []
    with session() as ws:
        quiet = _run(ws, dict(req, planId="idle"), "idle")
        overview = post("observe", quiet)
        assert not overview["totals"]["sent"] and overview["counts"]["RIP_RX"] > 0
        assert {v["scope"] for v in overview["communication"]["highest"]} == {"routing"}
        selected = deepcopy(snapshot)
        del selected["project"]["lab"]
        selected["project"]["runtime"]["devices"] = {"R1": {"rip": {"enabled": True}}}
        local = _run(ws, dict(snapshot=selected), "only-r1")
        assert local["project"]["runtime"]["ripDefaultEnabled"] is False
        assert {e["nodeId"] for e in rows(local["message"]["payload"], "RIP_TX")} == {"R1"}
        assert not rows(local["message"]["payload"], "RIP_RX")
        for period in (2000, 1000):
            item = dict(req, variation=dict(variable=variable, value=period))
            actual = _run(ws, item, f"period-{period}")
            payload = actual["message"]["payload"]
            report = post("report", dict(actual, linkId="L23"))
            first = rows(payload, "DELIVER")[0]
            off, on = rows(payload, "LINK")
            assert off["tMs"] == first["tMs"] + 200 and on["tMs"] == 3500
            assert report["actions"][-2]["causeSeq"] == first["seq"]
            assert report["totals"]["delivered"] == 3 and report["totals"]["lost"] == 2
            assert rows(payload, "DELIVER")[-1]["tMs"] > on["tMs"]
            periods.append({e["tMs"] for e in rows(payload, "RIP_TX") if e["nodeId"] == "R2"})
            records.append(_save(item, actual, str(period)))
            amounts.append(report["seq"])
        assert 1000 not in periods[0] and 1000 in periods[1]
        diff = post("compare", dict(left=records[0], right=records[1]))
        assert diff["singleVariable"] and diff["variable"]["id"] == variable and not diff["canSkipPrefix"]
        assert post("observe", quiet) == overview
    assert snapshot == original
    return dict(ripOnly=overview["counts"]["RIP_RX"], firstMs=first["tMs"], downMs=off["tMs"],
                upMs=on["tMs"], events=amounts, delivered=report["totals"]["delivered"])


def batch():
    p = dict(dict(cases())["38-burst"], runtime=dict(addressing="explicit"))
    req = dict(snapshot=post("files/open", dict(file=p))["snapshot"], planId="current")
    original = deepcopy(req)
    variable = "port.R1.lan20.mtu"
    values = [256, 576, 1500]
    groups = post("batch", dict(request=req, variable=variable, values=values))["groups"]
    assert [g["value"] for g in groups] == values
    assert len({g["inputDigest"] for g in groups}) == len(groups)
    fragments, saved = [], []
    with session() as ws:
        for group in groups:
            value = group["value"]
            item = dict(req, variation=dict(variable=variable, value=value))
            body = _run(ws, item, f"mtu-{value}")
            summary = post("report", body)
            assert summary["inputDigest"] == group["inputDigest"] and summary["totals"]["delivered"] == 4
            fragments.append(summary["totals"]["fragments"])
            if value in (576, 1500):
                saved.append(_save(item, body, str(value)))
        assert fragments == [28, 12, 0] and len(saved) == 2
        diff = post("compare", dict(left=saved[0], right=saved[1]))
        assert diff["singleVariable"] and diff["variable"]["id"] == variable
        assert diff["left"]["cursor"]["runId"] == "mtu-576" and diff["right"]["cursor"]["runId"] == "mtu-1500"
        changed = deepcopy(item)
        changed["snapshot"]["project"]["links"][0]["delayMs"] += 1
        extra = _save(changed, _run(ws, changed, "two-factors"), "两项改动")
        second = post("compare", dict(left=saved[0], right=extra))
        assert len(second["differences"]) == 2 and not second["singleVariable"]
    assert req == original
    return dict(values=values, fragments=fragments, selected=len(saved))


def capacity():
    request = example()
    snapshot = request["snapshot"]
    assignment = dict(nodeId="A", protocol="arp", role="receive", programId=None)
    limits = get("/api/v2/catalog")["limits"]
    checks = [
        ("batch", dict(request=request, variable="link.L.delayMs", values=list(range(13))), "/values", 12),
        ("versions/apply", dict(snapshot=snapshot, assignments=[assignment] * 513), "/assignments", 512),
    ]
    for key, name in (("nodes", "maxNodes"), ("links", "maxLinks"), ("plans", "maxPlans")):
        data = deepcopy(request)
        root = data["snapshot"]
        container = root if key == "plans" else root["project"]
        path = "/snapshot/plans" if key == "plans" else "/snapshot/project/" + key
        container[key] = [container[key][0]] * (limits[name] + 1)
        checks.append(("prepare", data, path, limits[name]))
    for route, body, path, bound in checks:
        try:
            post(route, body)
        except HTTPError as error:
            with error:
                detail = json.load(error)["detail"]
                assert error.code == 413 and detail["code"] == "LIMIT"
                assert detail["path"] == path and str(bound) in detail["message"]
        else:
            raise AssertionError(f"{path} 超限未被拒绝")
    recovered = post("prepare", request)
    assert recovered["budget"]["activeInputs"] == 1
    old = recovered["project"]
    old.pop("runtime")
    old["actions"] = [dict(linkId="L", up=bool(i % 2), tMs=100 + i) for i in range(513)]
    migrated = post("files/open", dict(file=old))
    assert migrated["planChecks"][0]["ready"]
    req = dict(snapshot=migrated["snapshot"], planId="current")
    assert post("prepare", req)["project"]["actions"] == old["actions"]
    return dict(rejected=len(checks), legacyActions=len(old["actions"]))


def _samples(first, load):
    readings = list(first["readings"])
    page = first
    while (offset := page["page"]["nextOffset"]) is not None:
        assert offset == len(readings) < first["page"]["total"]
        page = load(offset)
        assert page["cursor"] == first["cursor"] and page["readings"]
        readings.extend(page["readings"])
    assert len(readings) == first["page"]["total"]
    return readings


def capture_matrix():
    """Compare explicit runs, archived inputs and paged readings against reviewed source."""
    totals = dict(cases=0, rounds=0, events=0, readings=0)
    with session() as ws:
        for name, project in cases():
            project["runtime"] = dict(addressing="explicit")
            for level, (inputs, builtins) in enumerate(((False, False), (True, False), (True, True))):
                key = f"{name}-{level}"
                project["settings"].update(captureInputs=inputs, captureBuiltins=builtins)
                snapshot = post("files/open", dict(file=project))["snapshot"]
                request = dict(snapshot=snapshot, planId="current")
                body = _run(ws, request, key)
                payload = body["message"]["payload"]
                expected = run(project)
                assert expected["build"] == "test-extensions" and payload["build"] == "protocols-v1"
                assert dict(expected, build=payload["build"]) == payload, key
                _save(request, body, key)
                report = post("report", body)
                point = post("observe", dict(body, limit=100))
                assert point["capture"]["inputs"] == inputs and point["capture"]["builtins"] == builtins, key
                assert point["cursor"]["seq"] == report["seq"] == len(payload["events"]), key
                for field in ("sent", "delivered", "lost", "unfinished", "fragments"):
                    assert point["totals"][field] == report["metrics"][field], key
                # Compare all samples in order across different page boundaries.
                readings = _samples(point, lambda i: post("observe", dict(body, offset=i, limit=100)))
                assert readings == _samples(observe(body), lambda i: observe(dict(body, offset=i))), key
                totals["rounds"] += 1
                totals["events"] += report["seq"]
                totals["readings"] += len(readings)
            totals["cases"] += 1
            print(name, totals, flush=True)
    return totals


def main():
    parser = argparse.ArgumentParser(description="在独立端口核对 Windows 版的全部 v2 接口和本机执行")
    parser.add_argument("--exe", type=Path, required=True)
    parser.add_argument("--trusted-local", action="store_true", required=True)
    parser.add_argument("--port", type=int, default=59481)
    parser.add_argument("--matrix", action="store_true", help="追加全部分层场景的三种采集组合和分页读数核对")
    args = parser.parse_args()
    if not __debug__ or not 49152 <= args.port <= 65535:
        parser.error("请使用未关闭断言的 Python 和独立测试端口")
    with TemporaryDirectory() as work, desktop(args.exe.resolve(), Path(work), args.port):
        checks = [first_frame, routing, batch, capacity]
        if args.matrix:
            checks.append(capture_matrix)
        for check in checks:
            print(check.__name__, json.dumps(check(), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
