"""Launch a temporary integration tree. Do not install anything under C's paths."""
import json
import shutil
import subprocess
import sys

import pytest

from netsim.hardware import CONTRACTS
from netsim.wire import validate_message

PROJECT = CONTRACTS / "examples" / "direct.project.json"
STACK = """
from multiprocessing import current_process
from .instrument import Device

if current_process().name != "netsim-run":
    raise RuntimeError("imported outside the worker")

def register_devices(registry, settings):
    assert (settings.period_ms, settings.cold_arp, settings.warmup_ms) == (2000, True, 0)
    for kind in ("host", "switch", "router"):
        registry.register(kind, Device)
"""
DEVICE = """
class Device:
    def __init__(self, ctx, bindings):
        self.ctx = ctx
    def on_start(self):
        self.ctx.emit("DROP", dict(reason="test_marker"))
    def on_send(self, *args): pass
    def on_frame(self, *args): pass
    def on_link(self, *args): pass
    def on_timer(self, *args): pass
"""


@pytest.fixture
def integration(tmp_path):
    shutil.copytree(CONTRACTS.parents[1] / "netsim", tmp_path / "netsim",
                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    return tmp_path


def run(root, *flags):
    completed = subprocess.run(
        [sys.executable, "-m", "netsim", "run", str(PROJECT), *flags],
        cwd=root, capture_output=True, timeout=30,
    )
    raw = completed.stderr if completed.returncode else completed.stdout
    assert not (completed.stdout if completed.returncode else completed.stderr)
    value = json.loads(raw)
    validate_message(value)
    assert value["type"] == ("run.error" if completed.returncode else "run.completed")
    return value["payload"]


def test_local_stack_is_explicit_and_used_only_in_a_fresh_worker(integration):
    package = integration / "protocols"
    package.mkdir()
    (package / "__init__.py").write_text(STACK, encoding="utf-8")
    (package / "instrument.py").write_text(DEVICE, encoding="utf-8")
    assert run(integration, "--stack", "protocols")["code"] == "UNTRUSTED"
    assert run(integration, "--trusted-local")["code"] == "INVALID_PROJECT"
    result = run(integration, "--trusted-local", "--stack", "protocols")
    assert result["build"] == "protocols-v1"
    markers = [e["nodeId"] for e in result["events"] if e["kind"] == "DROP"]
    assert sorted(markers) == ["PC-A", "PC-B", "R1", "S1", "S2"]
    assert result["metrics"]["delivered"] == 0


def test_no_implicit_fallback_or_arbitrary_module_path(integration):
    missing = run(integration, "--trusted-local", "--stack", "protocols")
    assert missing["code"] == "INTERNAL" and "未装入" in missing["message"]
    rejected = run(integration, "--trusted-local", "--stack", "private.module")
    assert "private" not in rejected["message"]


def test_invalid_registration_does_not_expose_local_paths_or_exceptions(integration):
    package = integration / "protocols"
    package.mkdir()
    (package / "__init__.py").write_text("raise RuntimeError('private info')", encoding="utf-8")
    result = run(integration, "--trusted-local", "--stack", "protocols")
    assert result["code"] == "INTERNAL" and "导入失败" in result["message"]
    assert "private" not in result["message"]
