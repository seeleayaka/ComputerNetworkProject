"""Exercise actual loopback HTTP and WebSocket frames, not a mocked client."""
import json
import socket
import threading
import time
from contextlib import contextmanager
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import pytest
import uvicorn
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

from netsim.service import app
from netsim.wire import validate_message


@pytest.fixture(scope="module")
def local():
    with socket.socket() as listener, pytest.MonkeyPatch.context() as patch:
        listener.bind((app.HOST, 0))
        authority = f"{app.HOST}:{listener.getsockname()[1]}"
        patch.setattr(app, "AUTHORITY", authority)
        patch.setattr(app, "ORIGIN", "http://" + authority)
        server = uvicorn.Server(uvicorn.Config(app.create_app(delay=0.3), log_level="warning"))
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


def get(path, **headers):
    opener = build_opener(ProxyHandler({}))
    with opener.open(Request(app.ORIGIN + path, headers=headers), timeout=4) as response:
        assert "no-store" in response.headers["Cache-Control"]
        return json.load(response)


def read(ws):
    obj = json.loads(ws.recv(timeout=4))
    validate_message(obj)
    return obj


def connection(origin):
    return connect("ws://" + app.AUTHORITY + "/api/v1/ws", origin=origin,
                   proxy=None, open_timeout=4, close_timeout=2)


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


def test_static_catalog_examples_and_origin(local):
    assert get("/api/v1/health")["status"] == "ready"
    assert set(get("/api/v1/catalog")["devices"]) == {"host", "switch", "router"}
    assert get("/contracts/v1/examples/blank.project.json")["nodes"] == []
    with pytest.raises(HTTPError) as failure:
        get("/api/v1/session", Origin="https://example.invalid")
    assert failure.value.code == 403
    with pytest.raises(InvalidStatus):
        connection("https://example.invalid")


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
