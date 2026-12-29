"""Command-line trust boundary, legacy fixtures and UTF-8 v1 transport."""

from pathlib import Path
import subprocess
import sys

import pytest
import uvicorn

from netsim.__main__ import main
from netsim.hardware import CONTRACTS
from netsim.service import app
from netsim.wire import LIMITS, loads_json, validate_message

EXAMPLES = CONTRACTS / "examples"
LAN = EXAMPLES / "lan3.project.json"


def envelope(data: bytes, expected: str):
    response = loads_json(data.decode("utf-8"))
    validate_message(response)
    assert response["type"] == expected
    return response["payload"]


@pytest.fixture
def invoke(monkeypatch, capsysbinary):
    def command(*args):
        monkeypatch.setattr(sys, "argv", ["netsim", *map(str, args)])
        try:
            status = main()
        except SystemExit as exit_:
            status = exit_.code
        out, err = capsysbinary.readouterr()
        return status, out, err

    return command


def test_check_keeps_d1_synthetic_smoke_test(invoke):
    status, out, err = invoke("check")
    assert status == 0 and not err
    assert b"D1 synthetic" in out and b"host, switch, router" in out


def test_experiment_is_inert_by_default_and_writes_one_portable_result(invoke, tmp_path):
    file = CONTRACTS / "experiments/arp.experiment.json"
    assert invoke("experiment", file)[0] == 2
    status, out, err = invoke("experiment", file, "--check")
    assert status == 0 and not err and loads_json(out.decode()) == dict(valid=True, steps=["peer", "self"])
    target = tmp_path / "result.json"
    args = ("experiment", file, "--trusted-local", "--output", target)
    assert invoke(*args) == (0, b"", b"")
    result = envelope(target.read_bytes(), "protocol.chain.completed")
    assert [s["result"]["action"] for s in result["steps"]] == ["request", "skip"]
    assert invoke(*args)[0] == 1
    assert envelope(target.read_bytes(), "protocol.chain.completed") == result


def test_build_and_test_an_independent_library_without_an_entity(invoke, tmp_path):
    lab = CONTRACTS / "protocols"
    library = tmp_path / "可复用协议.json"
    status, out, err = invoke("protocol", "--source", "arp.initiator", "v1", lab / "arp.py",
                              "--source", "arp.responder", "v1", lab / "arp.py", "--output", library)
    assert status == 0 and not err and not out
    data = loads_json(library.read_text("utf-8"))
    assert data["roles"]["arp"] == {"initiator": "v1", "responder": "v1"}
    assert len(data["programs"]) == 1 and "nodes" not in data
    request = ("protocol", "--library", library, "--test", lab / "request.case.json")
    assert invoke(*request)[0] == 2
    status, out, err = invoke(*request, "--trusted-local")
    assert status == 0 and not err
    assert envelope(out, "protocol.completed")["result"]["action"] == "reply"
    assert invoke("protocol", "--library", library, "--output", library)[0] == 2
    assert invoke("protocol", "--library", library, "--source",
                  "arp.responder", "v1", lab / "arp-quiet.py")[0] == 2
    assert loads_json(library.read_text("utf-8")) == data


def test_sidecar_survives_check_run_inspect_report_and_rejects_wrong_pair(invoke, tmp_path):
    lab = CONTRACTS / "protocols"
    topology = lab / "two-host.project.json"
    lib = lab / "quiet.library.json"
    path = tmp_path / "quiet.json"
    assert invoke("check", topology, "--library", lib)[0] == 0
    assert invoke("run", topology, "--library", lib, "--trusted-local", "--output", path)[0] == 0
    status, out, _ = invoke("inspect", "H2", "--project", topology, "--library", lib,
                            "--replay", path, "--seq", "7")
    assert status == 0 and loads_json(out.decode())["cursor"]["counts"]["PROTOCOL"] == 1
    command = ("report", path, "--project", topology, "--library")
    status, out, _ = invoke(*command, lib)
    assert status == 0 and loads_json(out.decode())["losses"][0]["cause"]["tMs"] == 1500
    assert invoke(*command, lab / "arp.library.json")[0] == 2


@pytest.mark.parametrize("trusted", [False, True])
def test_serve_defaults_to_fixtures_and_stays_on_loopback(monkeypatch, invoke, trusted):
    launched = []
    monkeypatch.setattr(app, "create_app", lambda *, trusted_local=False, port=None: trusted_local)
    monkeypatch.setattr(uvicorn, "run", lambda server, **opts: launched.append((server, opts)))
    args = ["--trusted-local"] if trusted else []
    assert invoke("serve", *args) == (0, b"", b"")
    [(server, opts)] = launched
    assert server is trusted and opts["host"] == "127.0.0.1" and opts["port"] == app.PORT
    assert opts["workers"] == 1 and not opts["proxy_headers"]
    assert opts["ws_max_size"] == LIMITS["maxInputBytes"] and not opts["access_log"]


def test_preview_port_is_explicit_and_does_not_change_the_default(monkeypatch, invoke):
    server_ports, listeners = [], []
    monkeypatch.setattr(app, "create_app", lambda **kwargs: server_ports.append(kwargs["port"]))
    monkeypatch.setattr(uvicorn, "run", lambda server, **opts: listeners.append((opts["host"], opts["port"])))
    for bad in (-1, 0, 80, 1023, 65536):
        assert invoke("serve", "--port", bad)[0] == 2
    assert invoke("serve", "--port", 8793) == (0, b"", b"")
    assert invoke("serve") == (0, b"", b"")
    assert server_ports == [8793, None]
    assert listeners == [("127.0.0.1", 8793), ("127.0.0.1", 8792)]


@pytest.mark.parametrize("flags", [[], ["--trusted"], ["--tr"]])
def test_no_execution_or_output_without_full_trust_flag(tmp_path, invoke, flags):
    output = tmp_path / "private-name.json"
    status, out, err = invoke("run", LAN, *flags, "--output", output)
    assert status != 0 and not out and not output.exists()
    problem = envelope(err, "run.error")
    assert "--trusted-local" in problem["message"]
    if not flags:
        assert problem["code"] == "UNTRUSTED"
    assert b"private-name" not in err and b"lan3.project" not in err


@pytest.mark.parametrize(("content", "code"), [
    (None, "INVALID_PROJECT"), (b"\xff", "INVALID_PROJECT"),
    (b'{"secret":1,"secret":2}', "INVALID_PROJECT"),
    (b" " * LIMITS["maxInputBytes"] + b"{}", "LIMIT"),
])
def test_bounded_utf8_input_and_sanitized_errors(tmp_path, invoke, content, code):
    project = tmp_path / "private-name.json"
    if content is not None:
        project.write_bytes(content)
    status, out, err = invoke("run", project, "--trusted-local")
    assert status != 0 and not out
    assert envelope(err, "run.error")["code"] == code
    assert b"private-name" not in err and b"secret" not in err and b"Traceback" not in err


def test_existing_files_including_the_project_are_never_replaced(tmp_path, invoke):
    project = tmp_path / "工程.json"
    project.write_bytes(LAN.read_bytes())
    previous = tmp_path / "previous.json"
    previous.write_bytes(b"preserved")
    for target in (project, previous):
        status, out, err = invoke("run", project, "--trusted-local", "--output", target)
        assert status != 0 and not out
        assert "已存在" in envelope(err, "run.error")["message"]
    assert project.read_bytes() == LAN.read_bytes()
    assert previous.read_bytes() == b"preserved"


def test_during_run_newly_created_file_is_preserved(tmp_path, monkeypatch, invoke):
    target = tmp_path / "new.json"

    async def raced(project, key):
        target.write_bytes(b"other writer")
        return app.example_response(project, key)

    monkeypatch.setattr(app, "run_project", raced)
    status, out, err = invoke("run", LAN, "--trusted-local", "--output", target)
    assert status != 0 and not out and target.read_bytes() == b"other writer"
    assert "已存在" in envelope(err, "run.error")["message"]


def test_failed_run_preserves_program_diagnostics_and_creates_no_file(tmp_path, invoke):
    output = tmp_path / "out.json"
    status, out, err = invoke("run", EXAMPLES / "script.project.json", "--trusted-local",
                              "--output", output)
    assert status != 0 and not out and not output.exists()
    assert envelope(err, "run.error") == app.sample("script.error.json")["payload"]
    assert b"def on_frame" not in err and b"Traceback" not in err


@pytest.mark.parametrize("save", [False, True])
def test_real_module_command_emits_complete_v1_response(tmp_path, save):
    target = tmp_path / "回放.json"
    args = ["--output", str(target)] if save else []
    result = subprocess.run(
        [sys.executable, "-m", "netsim", "run", str(LAN), "--trusted-local", *args],
        cwd=Path(__file__).resolve().parents[2], capture_output=True, timeout=40,
    )
    assert result.returncode == 0 and not result.stderr, result.stderr.decode("utf-8")
    assert not result.stdout if save else not target.exists()
    payload = envelope(target.read_bytes() if save else result.stdout, "run.completed")
    assert payload["build"] != "d1-synthetic"
    assert payload["metrics"]["delivered"] == payload["metrics"]["sent"] == 2
    assert any(event["kind"] == "SWITCH" for event in payload["events"])
