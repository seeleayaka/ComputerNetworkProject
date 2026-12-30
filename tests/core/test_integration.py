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


def test_packaged_browser_checks_only_target_an_explicit_private_test_port(tmp_path, monkeypatch):
    from tests.core.recheck_service import browser_checks

    called = []
    monkeypatch.setattr(subprocess, "run", lambda cmd, **kw: called.append((cmd, kw)))
    monkeypatch.setenv("STUDIO_TEST_PORT", "8792")
    for port in (None, True, 8792, 8793, 49151, 65536):
        with pytest.raises(ValueError, match="独立端口"):
            browser_checks(tmp_path, port)
    js = tmp_path / "src/tests/studio/live.mjs"
    js.parent.mkdir(parents=True)
    js.write_text("// earlier default-port script", encoding="utf-8")
    with pytest.raises(ValueError, match="显式端口"):
        browser_checks(tmp_path, 59351)
    assert not called
    js.write_text("// --native-port", encoding="utf-8")
    browser_checks(tmp_path, 59351)
    assert [cmd for cmd, _ in called] == [
        ["node", js, "--running", "--native-port", "--traffic"],
        ["node", js, "--running", "--native-port", "--capture"],
        ["node", js, "--running", "--native-port", "--chain"],
        ["node", Path(__file__).resolve().with_name("recheck_build.mjs"), "--trusted-local"],
    ]
    for _, options in called:
        assert options["env"]["STUDIO_TEST_PORT"] == "59351"
        assert options["env"]["STUDIO_LAB_ROOT"] == str(tmp_path / "src")
        assert options["cwd"] == tmp_path / "src" and options["check"]
    js.with_name("peers-live.mjs").write_text("// five layers", encoding="utf-8")
    called.clear()
    browser_checks(tmp_path, 59351)
    assert [cmd[-1] for cmd, _ in called] == [
        "--traffic", "--capture", "--chain", "--devices", "--peers", "--services", "--trusted-local",
    ]
    js.with_name("steps-live.mjs").write_text("// five-layer replay and lessons", encoding="utf-8")
    called.clear()
    browser_checks(tmp_path, 59351)
    assert [cmd[-1] for cmd, _ in called][-2:] == ["--steps", "--trusted-local"]


@pytest.mark.parametrize("parts", [(), ("B",), ("C",), ("B", "C")])
def test_unified_commit_precedes_old_branches_and_never_fills_a_partial_tree(tmp_path, monkeypatch, parts):
    calls = []
    pinned = "d" * 40

    def resolve(root, role, ref):
        calls.append((role, ref))
        if role == "A":
            return dict(commit=pinned, paths=["netsim"], missing=[])
        present = ref != pinned or role in parts
        return dict(commit=ref, paths=[role] if present else [], missing=[] if present else [role])

    monkeypatch.setattr(integration, "snapshot", resolve)
    versions = integration._versions(tmp_path, "HEAD")
    assert calls[:3] == [("A", "HEAD"), ("C", pinned), ("B", pinned)]
    if parts:
        assert len(calls) == 3
        assert {v["commit"] for v in versions.values()} == {pinned}
        assert {role for role, v in versions.items() if v["missing"]} == {"B", "C"} - set(parts)
    else:
        assert versions["B"]["commit"] == "origin/lab/studio"
        assert versions["C"]["commit"] == "origin/lab/protocols"
    explicit = integration._versions(tmp_path, "HEAD", protocols="other-c", studio="other-b")
    assert explicit["B"]["commit"] == "other-b" and explicit["C"]["commit"] == "other-c"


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
    assert manifest["studioReplay"]["status"] == manifest["browserStatus"] == "not-run"


@pytest.mark.parametrize("outcome", ["pass", "mismatch", "partial", "empty", "crash"])
def test_studio_verification_counts_real_replays_separately(tmp_path, monkeypatch, outcome):
    """Exercise the driver boundary, including failed checks after npm succeeded."""
    monkeypatch.setattr(integration, "snapshot", lambda *a: dict(commit="a" * 40, paths=[], missing=[]))
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("studio/dist/index.html", "test fixture")
        archive.writestr("tests/core/recheck_roles.py", "")
    empty = BytesIO()
    with ZipFile(empty, "w"):
        pass
    archives = iter([buffer.getvalue(), empty.getvalue(), empty.getvalue()])
    monkeypatch.setattr(integration, "_git", lambda *a: next(archives))
    monkeypatch.setattr(shutil, "which", lambda tool: tool)
    monkeypatch.setattr(integration, "audit", lambda folder, other: (
        {"global": {}} if folder.name == "source-roles" else {"programmable": {}}))

    def execute(cmd, **kwargs):
        if cmd[0] != "node":
            return
        assert cmd[1].name == "recheck_studio.mjs" and cmd[-1] == "--integration"
        data = json.loads(kwargs["input"])
        assert data["recordingsStatus"] == "verified" and "前端测试" in data["passed"]
        assert data["status"] != "verified"
        mismatch = outcome == "mismatch"
        reply = dict(replays=dict(passed=1 if mismatch else 2, total=1 if outcome == "partial" else 2),
                     checks=dict(passed=4, total=4), failures=["roles/global"] if mismatch else [])
        return subprocess.CompletedProcess(cmd, int(outcome in ("crash", "mismatch")),
                                           stdout=b"" if outcome == "empty" else json.dumps(reply).encode())

    monkeypatch.setattr(subprocess, "run", execute)
    args = ["--with-studio", "--verify", "--trusted-local"]
    if outcome == "pass":
        integration.main(args, root=tmp_path)
    else:
        with pytest.raises(ValueError, match="工作台"):
            integration.main(args, root=tmp_path)
    manifest_file, = (tmp_path / "build").glob("*/manifest.json")
    data = json.loads(manifest_file.read_bytes())
    assert data["status"] == data["studioReplay"]["status"] == ("verified" if outcome == "pass" else "failed")
    assert data["browserStatus"] == "not-run" and data["recordingsStatus"] == "verified"
    if outcome == "mismatch":
        assert data["studioReplay"]["failures"] == ["roles/global"]
        assert "工作台" in data["step"]


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js is only needed for studio rechecks")
def test_studio_recheck_rejects_partial_manifest_before_loading_studio(tmp_path):
    script = Path(__file__).with_name("recheck_studio.mjs")
    data = dict(status="verified", cases={"programmable": {}}, roleCases={"global": {}})
    (tmp_path / "manifest.json").write_text(json.dumps(data), "utf-8")
    proc = subprocess.run(["node", script, tmp_path], capture_output=True, timeout=15)
    assert proc.returncode != 0 and "缺少对照" in proc.stderr.decode("utf-8")
    assert b"ERR_MODULE_NOT_FOUND" not in proc.stderr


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
