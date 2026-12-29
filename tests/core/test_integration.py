"""The integration command must also work when tests run outside a Git checkout."""
from io import BytesIO
import json
from pathlib import Path
import shutil
import stat
import subprocess
from zipfile import ZipFile, ZipInfo

import pytest

from netsim import integration
from netsim.service.app import sample


def test_snapshot_is_pinned_and_only_exports_owned_committed_files(tmp_path, monkeypatch):
    if shutil.which("git") is None:
        pytest.skip("requires Git for the isolated fixture")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(tmp_path / "no-global-config"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(key, raising=False)

    def git(*args):
        return integration._git(tmp_path, *args).decode().strip()

    git("init", "-q")
    for item in (*integration.REQUIRED["A"], *integration.REQUIRED["C"], "scenarios/sample.project.json",
                 "contracts/v1/devices/host.json", "tests/protocols/test_example.py", "workbench/old.js"):
        path = tmp_path / item
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"committed")
    git("add", ".")
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
    sha = git("rev-parse", "HEAD")
    (tmp_path / "protocols/__init__.py").write_bytes(b"dirty")
    (tmp_path / "protocols/untracked.py").write_bytes(b"untracked")
    refs = ["--protocols", sha, "--studio", "HEAD"]
    integration.main(refs, root=tmp_path)
    assert not (tmp_path / "build").exists()
    with pytest.raises(SystemExit, match="2"):
        integration.main([*refs, "--with-studio", "--prepare"], root=tmp_path)
    with pytest.raises(SystemExit, match="2"):
        integration.main(["--protocols", "unknown-version", "--prepare"], root=tmp_path)
    assert not (tmp_path / "build").exists()
    integration.main([*refs, "--prepare"], root=tmp_path)
    work, = (tmp_path / "build").iterdir()
    manifest = json.loads((work / "manifest.json").read_bytes())
    assert manifest["status"] == "prepared" and manifest["included"] == ["A", "C"]
    assert manifest["versions"]["C"]["commit"] == sha and manifest["versions"]["B"]["missing"]
    assert (work / "src/protocols/__init__.py").read_bytes() == b"committed"
    assert not (work / "src/protocols/untracked.py").exists()
    assert not (work / "src/workbench").exists()
    assert (tmp_path / "protocols/__init__.py").read_bytes() == b"dirty"
    assert git("rev-parse", "HEAD") == sha


@pytest.mark.parametrize("option", ["--verify", "--package"])
def test_no_execution_without_trust(tmp_path, option):
    with pytest.raises(SystemExit, match="2"):
        integration.main([option], root=tmp_path)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("name", ["../escaped", "tests/../../file", "C:/escape", "a\\file", ".git/config",
                                  "studio/.git./x", "drive:stream", "symlink"])
def test_untrusted_archive_entries_rejected_before_write(tmp_path, name):
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        info = ZipInfo(name)
        if name == "symlink":
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(info, "test")
    if name == "a\\file":
        # The Windows writer replaces backslashes. Test an actual foreign entry.
        buffer = BytesIO(buffer.getvalue().replace(b"a/file", b"a\\file"))
    with pytest.raises(ValueError, match="归档路径"):
        integration._unpack(buffer, tmp_path / "empty")
    assert not list(tmp_path.iterdir())


def test_failure_keeps_manifest_and_stops_before_build(tmp_path, monkeypatch):
    monkeypatch.setattr(integration, "snapshot", lambda *args: dict(commit="a" * 40, paths=[], missing=[]))
    buffer = BytesIO()
    with ZipFile(buffer, "w"):
        pass
    monkeypatch.setattr(integration, "_git", lambda *args: buffer.getvalue())

    def fail(cmd, **kwargs):
        assert cmd[-2:] == ("netsim.wire", "--check")
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(subprocess, "run", fail)
    with pytest.raises(subprocess.CalledProcessError):
        integration.main(["--package", "--trusted-local", "--with-studio"], root=tmp_path)
    work, = (tmp_path / "build").iterdir()
    manifest = json.loads((work / "manifest.json").read_bytes())
    assert manifest["included"] == ["A", "C", "B"]
    assert manifest["step"] == "v1 样例" and manifest["status"] == "failed"
    assert not manifest["passed"] and "archive" not in manifest


def write_fixture(folder: Path, run_id):
    folder.mkdir()
    run = sample("run.completed.json")
    run["runId"] = run_id
    run["payload"]["build"] = "protocols-v1"
    (folder / "test.json").write_text(json.dumps(run), "utf-8")
    (folder / "test.project.json").write_text(json.dumps(sample("lan3.project.json")), "utf-8")
    (folder / "summary.csv").write_text(
        f"case,runId,sent,delivered,lost,fragments\ntest,{run_id},2,2,0,0\n", "utf-8-sig")
    return run


def test_two_runs_require_equal_inputs_and_payload_even_if_totals_match(tmp_path):
    source, portable = tmp_path / "source", tmp_path / "exe"
    write_fixture(source, "one")
    other = write_fixture(portable, "two")
    checks = integration.audit(source, portable)
    assert checks["test"]["events"] == len(other["payload"]["events"])
    assert len((source / "test.packets.csv").read_text("utf-8").splitlines()) == 3
    other["payload"]["endMs"] += 1
    (portable / "test.json").write_text(json.dumps(other), "utf-8")
    with pytest.raises(ValueError, match="回放不同.*endMs"):
        integration.audit(source, portable)
    (portable / "test.project.json").write_text("{}", "utf-8")
    with pytest.raises(ValueError, match="工程输入不同"):
        integration.audit(source, portable)


@pytest.mark.parametrize("content", ["", "../bad", "x\nx", "test,wrong,2,2,0,0"])
def test_empty_unsafe_duplicate_or_inconsistent_summaries_fail(tmp_path, content):
    folder = tmp_path / "result"
    write_fixture(folder, "one")
    (folder / "summary.csv").write_text("case,runId,sent,delivered,lost,fragments\n" + content, "utf-8")
    with pytest.raises(ValueError):
        integration.audit(folder)
