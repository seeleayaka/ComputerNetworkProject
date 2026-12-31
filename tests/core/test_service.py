"""Exercise actual loopback HTTP and WebSocket frames, not a mocked client."""
import json
import socket
import threading
import time
from contextlib import contextmanager
from http.client import HTTPResponse
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener

import pytest
import uvicorn
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

from netsim.service import app
from netsim.wire import LIMITS, validate_message


@contextmanager
def loopback(trusted_local=False, provider=None, *, explicit=False):
    with socket.socket() as listener, pytest.MonkeyPatch.context() as patch:
        listener.bind((app.HOST, 0))
        authority = f"{app.HOST}:{listener.getsockname()[1]}"
        if not explicit:
            patch.setattr(app, "AUTHORITY", authority)
        patch.setattr(app, "ORIGIN", "http://" + authority)
        server = uvicorn.Server(uvicorn.Config(
            app.create_app(delay=0.3, trusted_local=trusted_local, provider=provider,
                           port=listener.getsockname()[1] if explicit else None), log_level="warning",
        ))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started:
                assert thread.is_alive() and time.monotonic() < deadline
                time.sleep(0.01)
            yield
        finally:
            server.should_exit = True
            thread.join(timeout=5)
            assert not thread.is_alive()


@pytest.fixture
def local():
    with loopback():
        yield


def get(path, **headers):
    opener = build_opener(ProxyHandler({}))
    with opener.open(Request(app.ORIGIN + path, headers=headers), timeout=4) as response:
        assert "no-store" in response.headers["Cache-Control"]
        return json.load(response)


def read(ws, timeout=4):
    obj = json.loads(ws.recv(timeout=timeout))
    validate_message(obj)
    return obj


def connection(origin):
    return connect("ws://" + app.AUTHORITY + "/api/v1/ws", origin=origin,
                   proxy=None, open_timeout=4, close_timeout=2, max_size=LIMITS["maxResultBytes"])


@contextmanager
def session():
    with connection(app.ORIGIN) as ws:
        ws.send(json.dumps(app.message("session.open", token=get("/api/v1/session")["token"])))
        first = read(ws)
        assert first["type"] == "session.ready"
        assert first["payload"]["limits"]["maxNodes"] == 32
        yield ws


def start(ws, run_id, filename="lan3.project.json", trusted=True):
    request = app.sample("run.start.json")
    request["runId"] = run_id
    request["payload"] = {"project": app.sample(filename), "trusted": trusted}
    ws.send(json.dumps(request))


def protocol_test(key, library="arp", trusted=True):
    folder = app.CONTRACTS / "protocols"
    return {"v": 1, "type": "protocol.test", "runId": key, "payload": {
        "protocols": json.loads((folder / f"{library}.library.json").read_bytes()),
        "case": json.loads((folder / "request.case.json").read_bytes()), "trusted": trusted,
    }}


def test_alternate_port_accepts_only_its_own_origin_and_host():
    original = app.ORIGIN
    with loopback(explicit=True):
        assert get("/api/v1/health", Origin=app.ORIGIN)["status"] == "ready"
        with pytest.raises(HTTPError) as wrong_port:
            get("/api/v1/session", Origin=original)
        assert wrong_port.value.code == 403
        with pytest.raises(HTTPError) as wrong_host:
            get("/api/v1/health", Host=app.AUTHORITY)
        assert wrong_host.value.code == 403
        target = app.ORIGIN.replace("http:", "ws:") + "/api/v1/ws"
        with pytest.raises(InvalidStatus):
            connect(target, origin=original, proxy=None, open_timeout=5)
        with connect(target, origin=app.ORIGIN, proxy=None, open_timeout=5) as ws:
            ws.send(json.dumps(app.message("session.open", token=get("/api/v1/session")["token"])))
            assert read(ws)["type"] == "session.ready"


def test_sample_server_rejects_even_a_trusted_role_test(local):
    with session() as ws:
        ws.send(json.dumps(protocol_test("preview")))
        assert read(ws)["payload"]["code"] == "UNTRUSTED"
        assert get("/api/v1/health")["status"] == "ready"


def test_experiment_presets_and_preview_cannot_execute(local):
    index = get("/api/v1/experiments")
    item = next(t for t in index["experiments"] if t["id"] == "arp")
    experiment = get(item["url"])
    assert "trusted" not in experiment and len(experiment["steps"]) == item["steps"]
    with pytest.raises(HTTPError) as error:
        get("/api/v1/experiments/unknown")
    assert error.value.code == 404
    with session() as ws:
        ws.send(json.dumps(app.message("protocol.chain", "preview", experiment=experiment, trusted=True)))
        assert read(ws)["payload"]["code"] == "UNTRUSTED"


def test_extract_rejects_non_object_messages_before_accessing_fields(local):
    valid = app.sample("lan3.project.json")
    for project, message in (({}, None), ({}, []), (valid, None), (valid, 1), (valid, "bad")):
        request = Request(app.ORIGIN + "/api/v1/extract",
                          data=json.dumps(dict(project=project, message=message)).encode(),
                          headers={"Content-Type": "application/json", "Origin": app.ORIGIN})
        with pytest.raises(HTTPError) as rejected:
            build_opener(ProxyHandler({})).open(request, timeout=5)
        assert rejected.value.code == 422
        assert json.load(rejected.value)["detail"]["path"] == "/message"
    assert get("/api/v1/health")["status"] == "ready"


def test_chain_shares_socket_with_capture_and_recovers_from_invalid_graph():
    with loopback(trusted_local=True), session() as ws:
        experiment = get("/api/v1/experiments/arp")
        req = app.message("protocol.chain", "invalid", experiment=experiment, trusted=True)
        experiment["steps"][0]["case"]["inputs"]["local_ip"] = {"$from": "peer", "field": "action"}
        ws.send(json.dumps(req))
        problem = read(ws)
        assert problem["type"] == "run.error" and problem["payload"]["path"] == "/steps/0/case/inputs/local_ip"
        data = protocol_test("one")["payload"]
        p = json.loads((app.CONTRACTS / "experiments/capture.project.json").read_bytes())
        p["protocols"] = data["protocols"]
        ws.send(json.dumps(app.message("run.start", "capture", project=p, trusted=True)))
        assert read(ws)["type"] == "run.accepted"
        msg = read(ws, 20)
        assert msg["type"] == "run.completed"
        request = Request(app.ORIGIN + "/api/v1/extract", data=json.dumps(dict(
            project=p, message=msg, seq=3, part="experiment")).encode(),
            headers={"Content-Type": "application/json", "Origin": app.ORIGIN})
        with build_opener(ProxyHandler({})).open(request, timeout=8) as response:
            selected = json.load(response)
        assert "trusted" not in selected
        first = selected["steps"][0]
        first["case"]["inputs"]["target_ip"] = first["case"]["inputs"]["local_ip"]
        ws.send(json.dumps(app.message("protocol.chain", "retry", experiment=selected, trusted=True)))
        assert read(ws)["type"] == "run.accepted"
        answer = read(ws, 20)
        assert answer["type"] == "protocol.chain.completed"
        row, = answer["payload"]["steps"]
        assert row["result"]["action"] == "skip" and row["differences"] == ["action", "reason"]
        assert get("/api/v1/health")["status"] == "ready"


def test_cancel_chain_and_handle_a_program_failure_on_the_same_connection():
    with loopback(trusted_local=True), session() as ws:
        data = get("/api/v1/experiments/arp")
        program = data["protocols"]["programs"][0]
        original = program["source"]
        program["source"] = "class Program:\n    def on_resolve(self, *args):\n        while True: pass"
        ws.send(json.dumps(app.message("protocol.chain", "long", experiment=data, trusted=True)))
        assert read(ws)["type"] == "run.accepted"
        assert get("/api/v1/health")["status"] == "busy"
        ws.send(json.dumps(app.message("run.cancel", "long")))
        assert read(ws, 10)["type"] == "run.cancelled"
        assert get("/api/v1/health")["status"] == "ready"
        program["source"] = "class Program:\n    def on_resolve(self, *args):\n        return 1/0"
        ws.send(json.dumps(app.message("protocol.chain", "bad", experiment=data, trusted=True)))
        assert read(ws)["type"] == "run.accepted"
        issue = read(ws, 20)["payload"]
        assert issue["code"] == "PROGRAM_RUNTIME" and issue["programId"] == program["id"]
        assert issue["line"] == 3 and "peer" in issue["message"]
        program["source"] = original
        ws.send(json.dumps(app.message("protocol.chain", "good", experiment=data, trusted=True)))
        assert read(ws)["type"] == "run.accepted"
        assert read(ws, 20)["type"] == "protocol.chain.completed"


def test_same_socket_runs_standalone_case_and_network_after_failure():
    with loopback(trusted_local=True), session() as ws:
        ws.send(json.dumps(protocol_test("denied", trusted=False)))
        assert read(ws)["payload"]["code"] == "UNTRUSTED"
        bad = protocol_test("bad-case")
        del bad["payload"]["case"]["inputs"]["local_ip"]
        ws.send(json.dumps(bad))
        assert read(ws)["payload"]["code"] == "INVALID_PROJECT"
        for library, expected in [("arp", "reply"), ("quiet", "ignore")]:
            request = protocol_test(library, library)
            ws.send(json.dumps(request))
            assert read(ws)["type"] == "run.accepted"
            response = read(ws, 20)
            assert response["type"] == "protocol.completed"
            assert response["payload"]["result"]["action"] == expected
            assert "events" not in response["payload"]
            p = json.loads((app.CONTRACTS / "protocols/two-host.project.json").read_bytes())
            p["protocols"] = request["payload"]["protocols"]
            ws.send(json.dumps(app.message("run.start", library + "-network", project=p, trusted=True)))
            assert read(ws)["type"] == "run.accepted"
            completed = read(ws, 20)
            assert completed["type"] == "run.completed"
            decision = next(e for e in completed["payload"]["events"]
                            if e["kind"] == "PROTOCOL" and e["data"]["role"] == "responder")
            assert decision["data"]["action"] == expected
            assert decision["data"]["programId"] == response["payload"]["programId"]
            assert completed["payload"]["metrics"]["delivered"] == int(expected == "reply")


def test_static_catalog_examples_and_origin(local):
    assert get("/api/v1/health")["status"] == "ready"
    assert get("/api/v1/protocols") == json.loads((app.CONTRACTS / "protocol-catalog.json").read_bytes())
    assert set(get("/api/v1/catalog")["devices"]) == {"host", "switch", "router"}
    assert get("/contracts/v1/examples/blank.project.json")["nodes"] == []
    with pytest.raises(HTTPError) as failure:
        get("/api/v1/session", Origin="https://example.invalid")
    assert failure.value.code == 403
    with pytest.raises(InvalidStatus):
        connection("https://example.invalid")


def test_scenario_index_is_read_only_and_never_substitutes_a_fixture(tmp_path, monkeypatch):
    root = tmp_path / "scenarios"
    monkeypatch.setattr(app.scenarios, "directory", lambda: root)
    endpoint = "/api/v1/scenarios"
    name = "课题 二/单向 #1%.project.json"
    url = endpoint + "/" + quote(name)
    project = app.sample("direct.project.json")
    marker = tmp_path / "must-not-run"
    project["programs"][0]["source"] = f"open({str(marker)!r}, 'xb').close()"
    raw = json.dumps(project, ensure_ascii=False).encode("utf-8-sig")
    with loopback(trusted_local=True):
        assert get(endpoint) == {"v": 1, "scenarios": []}
        for relative in (name, ".hidden.json", ".local/work.json", "build/work.json",
                         "../unpublished.json", "private.py"):
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
        for fixture in ("run.completed.json", "blank.project.json", "invalid-port.project.json"):
            (root / fixture).write_bytes((app.EXAMPLES / fixture).read_bytes())
        (root / "large.json").write_bytes(raw + b" " * app.LIMITS["maxInputBytes"])
        (root / "other.json").write_bytes(b'{"private":"local settings"}')
        assert get(endpoint) == {"v": 1, "scenarios": [{"file": name, "url": url}]}
        assert get(url) == project
        assert not marker.exists()
        assert get("/api/v1/health")["status"] == "ready"
        for path in ("other.json", ".hidden.json", "private.py", "%2e%2e/unpublished.json",
                     "run.completed.json", "large.json"):
            with pytest.raises(HTTPError) as missing:
                get(endpoint + "/" + path)
            assert missing.value.code == 404
        with pytest.raises(HTTPError) as cross_site:
            get(url, Origin="https://example.invalid")
        assert cross_site.value.code == 403
        # An edit between listing and opening must be checked again.
        (root / name).write_text("{}", encoding="utf-8")
        with pytest.raises(HTTPError) as stale:
            get(url)
        assert stale.value.code == 404
        assert get(endpoint)["scenarios"] == []


def test_standard_library_needs_no_topology_and_is_not_executed_or_listed_as_a_project(tmp_path, monkeypatch):
    monkeypatch.setattr(app.scenarios, "directory", lambda: tmp_path)
    endpoint = "/api/v1/protocols/standard"
    example = json.loads((app.CONTRACTS / "protocols/arp.library.json").read_bytes())
    marker = tmp_path / "must-not-run"
    example["programs"][0]["source"] = f"open({str(marker)!r}, 'xb').close()"
    (tmp_path / "private.library.json").write_text(json.dumps(example), "utf-8")
    path = tmp_path / "standard.library.json"
    with loopback():
        for data in (None, "{}", "not valid json", json.dumps(app.sample("lan3.project.json"))):
            if data is not None:
                path.write_text(data, "utf-8")
            with pytest.raises(HTTPError) as exc:
                get(endpoint)
            assert exc.value.code == 404
        path.write_text(json.dumps(example), "utf-8")
        assert get(endpoint) == example and not marker.exists()
        assert get("/api/v1/scenarios")["scenarios"] == []
        with pytest.raises(HTTPError) as exc:
            get(endpoint, Origin="https://example.invalid")
        assert exc.value.code == 403


def post_plan(body, content_type="application/json", origin=None):
    headers = {"Content-Type": content_type, "Origin": origin or app.ORIGIN}
    request = Request(app.ORIGIN + "/api/v1/plan", data=body, headers=headers)
    with build_opener(ProxyHandler({})).open(request, timeout=8) as response:
        assert "no-store" in response.headers["Cache-Control"]
        return json.load(response)


def test_preflight_without_session_trust_or_execution(local):
    project = app.sample("campus.project.json")
    project["programs"][0]["source"] = "this is deliberately invalid Python!"
    expected = app.plan(project)
    raw = json.dumps(project).encode()
    result = post_plan((raw[i:i + 512] for i in range(0, len(raw), 512)), "application/json; charset=utf-8")
    assert result == expected
    assert len(result["packets"]) == 30
    assert "deliberately" not in json.dumps(result)
    assert get("/api/v1/health")["status"] == "ready"
    with pytest.raises(HTTPError) as cross_site:
        post_plan(raw, origin="https://example.invalid")
    assert cross_site.value.code == 403
    with pytest.raises(HTTPError) as wrong_media:
        post_plan(raw, content_type="text/plain")
    assert wrong_media.value.code == 415


@pytest.mark.parametrize("extra", ["", "Expect: 100-continue\r\n"])
def test_preflight_rejects_without_waiting_for_a_missing_body(local, extra):
    # No body follows. The listener must send the final rejection even when
    # the client asks for permission to start transmitting the project.
    host, port = app.AUTHORITY.split(":")
    with socket.create_connection((host, int(port)), timeout=3) as sock:
        sock.sendall((f"POST /api/v1/plan HTTP/1.1\r\nHost: {app.AUTHORITY}\r\n"
                      "Origin: https://example.invalid\r\nConnection: close\r\n"
                      f"Content-Length: 20\r\n{extra}\r\n").encode("ascii"))
        with HTTPResponse(sock) as response:
            response.begin()
            assert response.status == 403
            assert json.load(response) == {"detail": "local requests only"}


def test_preflight_checks_chunked_size_before_decode_and_provides_field_path(local):
    for body, status, path in (
        ([b" " * 65536] * 16 + [b" "], 413, None),
        (bytes([255]), 422, None),
        (b'{"a":0,"a":1}', 422, None),
        (json.dumps(app.sample("invalid-port.project.json")).encode(), 422, "/links/1/a/portId"),
    ):
        with pytest.raises(HTTPError) as bad:
            post_plan(body)
        assert bad.value.code == status
        problem = json.load(bad.value)["detail"]
        assert problem["path"] == path
        assert set(problem) == {"code", "message", "nodeId", "path"}


def test_token_is_one_time_and_invalid_frames_close(local):
    hello = app.message("session.open", token=get("/api/v1/session")["token"])
    with connection(app.ORIGIN) as ws:
        ws.send(json.dumps(hello))
        assert read(ws)["type"] == "session.ready"
        ws.send('{"v":1,"v":2}')
        with pytest.raises(ConnectionClosed):
            ws.recv(timeout=4)
    with connection(app.ORIGIN) as ws:
        ws.send(json.dumps(hello))
        with pytest.raises(ConnectionClosed):
            ws.recv(timeout=4)


def test_replay_validation_and_recovery(local):
    with session() as ws:
        start(ws, "no-trust", trusted=False)
        assert read(ws)["payload"]["code"] == "UNTRUSTED"
        start(ws, "bad-ref", "invalid-port.project.json")
        assert read(ws)["payload"] == app.sample("invalid-port.error.json")["payload"]
        start(ws, "syntax", "script.project.json")
        assert read(ws)["type"] == "run.accepted"
        assert read(ws)["payload"] == app.sample("script.error.json")["payload"]
        start(ws, "good")
        assert read(ws)["type"] == "run.accepted"
        result = read(ws)
        assert result["runId"] == "good"
        assert result["payload"] == app.sample("run.completed.json")["payload"]


def test_no_fake_run_for_modified_program(local):
    with session() as ws:
        obj = app.sample("run.start.json")
        obj["payload"]["project"]["programs"][0]["source"] = "raise AssertionError()"
        ws.send(json.dumps(obj))
        assert read(ws)["type"] == "run.accepted"
        assert read(ws)["payload"]["code"] == "INVALID_PROJECT"


def test_cancel_busy_and_disconnect(local):
    with session() as other, session() as first:
        start(first, "one")
        assert read(first)["type"] == "run.accepted"
        start(other, "two")
        assert read(other)["payload"]["code"] == "BUSY"
        first.send(json.dumps(app.message("run.cancel", "one")))
        assert read(first)["type"] == "run.cancelled"
        start(first, "three")
        assert read(first)["type"] == "run.accepted"
    deadline = time.monotonic() + 3
    while get("/api/v1/health")["status"] != "ready":
        assert time.monotonic() < deadline
        time.sleep(0.01)


def edited(ws, key, source):
    obj = app.sample("run.start.json")
    obj["runId"] = key
    obj["payload"]["project"]["programs"][0]["source"] = source
    ws.send(json.dumps(obj))
    assert read(ws)["type"] == "run.accepted"


def test_live_run_checks_trust_and_recovers_from_source_errors():
    with loopback(trusted_local=True), session() as ws:
        assert get("/api/v1/health")["build"] == "d2-lan-probe"
        start(ws, "untrusted", trusted=False)
        assert read(ws)["payload"]["code"] == "UNTRUSTED"
        start(ws, "bad-script", "script.project.json")
        assert read(ws)["type"] == "run.accepted"
        assert read(ws, 20)["payload"] == app.sample("script.error.json")["payload"]
        edited(ws, "filter", """class Program:
    def on_frame(self, ingress, frame, ports, fdb, now_ms):
        return {"learn": False, "outputs": [], "reason": "filter"}
""")
        result = read(ws, 20)
        assert result["type"] == "run.completed"
        assert result["runId"] == "filter"
        assert result["payload"]["metrics"]["lost"] == 2
        start(ws, "retry")
        assert read(ws)["type"] == "run.accepted"
        result = read(ws, 20)
        assert result["payload"]["build"] == "d2-lan-probe"
        assert result["payload"]["metrics"]["delivered"] == 2


def test_live_cancel_disconnect_and_release():
    with loopback(trusted_local=True), session() as other:
        with session() as ws:
            edited(ws, "slow", "while True: pass")
            assert get("/api/v1/health")["status"] == "busy"
            start(other, "overlap")
            assert read(other)["payload"]["code"] == "BUSY"
            ws.send(json.dumps(app.message("run.cancel", "slow")))
            assert read(ws, 10)["type"] == "run.cancelled"
            assert get("/api/v1/health")["status"] == "ready"
            # Late cancellation cannot add a second terminal or cancel another run.
            ws.send(json.dumps(app.message("run.cancel", "slow")))
            edited(ws, "disconnect", "while True: pass")
        deadline = time.monotonic() + 10
        while get("/api/v1/health")["status"] != "ready":
            assert time.monotonic() < deadline
            time.sleep(0.02)
        start(other, "recovered")
        assert read(other)["type"] == "run.accepted"
        assert read(other, 20)["type"] == "run.completed"


def register_test_router(registry, settings):
    """Importable function executed in the worker. No global topology needed."""
    from netsim.runner.provider import RunSettings

    assert settings == RunSettings(3000, False, 2000)
    assert not hasattr(settings, "dropOnce")

    class Router:
        def __init__(self, ctx, bindings):
            assert set(bindings) == {"rip"}
            self.ctx = ctx

        def on_start(self):
            row = dict(prefix="192.168.1.0/24", metric=1, via=None, portId="eth0",
                       direct=True, updatedMs=self.ctx.now_ms)
            self.ctx.emit("ROUTE", dict(
                prefix=row["prefix"], before=None, after=row, reason="direct",
                patch=[{"path": f"/nodes/{self.ctx.node_id}/routes", "value": [row]}],
            ))

        def on_send(self, *args): pass
        def on_timer(self, key): pass
        def on_link(self, port_id, up): pass
        def on_frame(self, port_id, raw): pass

    registry.register("router", Router)


def test_registered_stack_is_chosen_locally_and_never_from_project_source():
    from netsim.runner.provider import StackProvider

    request = app.sample("run.start.json")
    data = request["payload"]["project"]
    data["settings"].update(periodMs=3000, coldArp=False, warmupMs=2000)
    data["nodes"] = [dict(data["nodes"][0], type="router", bindings={"rip": "rip-v1"})]
    data["links"], data["flows"] = [], []
    data["programs"] = [dict(id="rip-v1", slot="rip", name="rip", revision=1,
                            source="class Program:\n    def on_entry(self, *args): pass\n")]
    with loopback(trusted_local=True), session() as ws:
        ws.send(json.dumps(request))
        rejected = read(ws)
        assert rejected["type"] == "run.error"
        assert rejected["payload"]["path"] == "/nodes/0/type"
    provider = StackProvider("test-router-v1", register_test_router)
    with pytest.raises(ValueError):
        app.create_app(provider=provider)
    with loopback(trusted_local=True, provider=provider), session() as ws:
        assert get("/api/v1/health")["build"] == "test-router-v1"
        ws.send(json.dumps(request))
        assert read(ws)["type"] == "run.accepted"
        result = read(ws, 20)
        assert result["type"] == "run.completed"
        assert result["payload"]["build"] == "test-router-v1"
        assert result["payload"]["initial"]["nodes"]["A"]["routes"][0]["updatedMs"] == -2000
        assert result["payload"]["endMs"] == 3500
