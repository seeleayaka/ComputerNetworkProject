"""Exercise the frozen executable entry without opening a real browser."""
import os
import socket
import sys

import pytest

from netsim import hardware
from netsim.__main__ import main
from netsim.runner import provider
from netsim.service import app, desktop


def frozen(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["NetworkLab.exe"])
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(hardware, "CONTRACTS", tmp_path / "contracts/v1")
    page = tmp_path / "studio/dist/index.html"
    page.parent.mkdir(parents=True)
    return page


def test_frozen_cli_only_prompts_for_packaged_studio_without_arguments(tmp_path, monkeypatch):
    page = frozen(tmp_path, monkeypatch)
    monkeypatch.setattr(desktop, "launch", lambda: 42)
    with pytest.raises(SystemExit) as error:
        main()
    assert error.value.code == 2
    page.touch()
    assert main() == 42
    monkeypatch.setattr(sys, "argv", ["NetworkLab.exe", "--help"])
    with pytest.raises(SystemExit) as help_exit:
        main()
    assert help_exit.value.code == 0


@pytest.mark.parametrize("answer", ["", "n", "yes please", None])
def test_declining_or_eof_never_starts_a_service(monkeypatch, answer):
    def confirm(prompt):
        if answer is None:
            raise EOFError
        return answer

    monkeypatch.setattr("builtins.input", confirm)
    monkeypatch.setattr(desktop, "local_provider", lambda: pytest.fail("未经确认不应加载协议包"))
    assert desktop.launch() == 0


@pytest.mark.parametrize("outcome", ["ready", "busy", "no-browser"])
def test_open_only_after_own_listener_is_ready(tmp_path, monkeypatch, capsys, outcome):
    # Use an actual listener and intercept only the OS default-browser call.
    package = tmp_path / "__init__.py"
    package.write_text("raise RuntimeError('must not execute on launch')", encoding="utf-8")
    monkeypatch.setattr(provider, "_ENTRY", package)
    monkeypatch.setattr("builtins.input", lambda prompt: "Y")
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True)
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False)
    opened = []

    async def stop(self):
        self.should_exit = True

    def open_url(url):
        assert url == desktop.ORIGIN + "/"
        with socket.create_connection((app.HOST, port), timeout=2):
            opened.append(url)
        if outcome == "no-browser":
            raise OSError

    monkeypatch.setattr(desktop._DesktopServer, "main_loop", stop)
    monkeypatch.setattr(os, "startfile", open_url, raising=False)
    with socket.socket() as listener:
        listener.bind((app.HOST, 0))
        port = listener.getsockname()[1]
        if outcome == "busy":
            listener.listen()
        else:
            listener.close()
        monkeypatch.setattr(app, "PORT", port)
        monkeypatch.setattr(desktop, "PORT", port)
        monkeypatch.setattr(desktop, "ORIGIN", f"http://{app.HOST}:{port}")
        status = desktop.launch()
    output = capsys.readouterr().out
    if outcome == "busy":
        assert status == 1 and not opened and str(port) in output
        assert "--port 8793" in output and "http://127.0.0.1:8793/" in output
    else:
        assert status == 0 and opened == [desktop.ORIGIN + "/"]
        assert desktop.ORIGIN in output
        assert "--port 8793" not in output
        assert ("复制" in output) == (outcome == "no-browser")
