"""Check archive layout and missing-resource behavior without running PyInstaller."""
from pathlib import Path
import re
from zipfile import ZipFile

import pytest

from netsim import package
from netsim.service import scenarios
from netsim.wire import loads_json, validate_project


def test_export_separates_source_runtime_and_user_data(tmp_path):
    source = tmp_path / "源程序"
    runtime = tmp_path / "app"
    runtime.mkdir()
    package._source(package.ROOT, source)
    for file in (source / "docs/python-lab/source.md", source / "环境及配置说明.md"):
        refs = re.findall(r"\]\(([^)]+\.md)\)", file.read_text(encoding="utf-8"))
        assert {"extensions.md", "web-guide.md", "five-layers.md", "device-roles.md"} <= {
            Path(ref).name for ref in refs
        }
        for ref in refs:
            assert (file.parent / ref).resolve() == (source / "docs/python-lab" / Path(ref).name).resolve()
            assert (file.parent / ref).is_file()
    package._runtime_assets(source, runtime)
    for entry in ("learn", "flood", "direct", "campus"):
        validate_project(loads_json((runtime / f"examples/{entry}.json").read_text("utf-8")))
    (tmp_path / "separate.json").write_text("private", "utf-8")
    cache = source / "netsim/__pycache__"
    cache.mkdir(exist_ok=True)
    (cache / "__init__.cpython-312.pyc").write_bytes(b"machine-specific bytecode")
    (source / "pack.log").write_bytes(b"local build paths")
    archive = package._archive(runtime, source)
    with ZipFile(archive) as opened:
        paths = set(opened.namelist())
        assert opened.testzip() is None
        assert "NetworkLab-Core/源程序/netsim/__main__.py" in paths
        assert "NetworkLab-Core/源程序/contracts/v2/frame.prepare.json" in paths
        assert "NetworkLab-Core/源程序/tests/core/recheck_studio.mjs" in paths
        assert not any("/可直接运行程序/" in n and n.endswith("recheck_studio.mjs") for n in paths)
        assert "NetworkLab-Core/源程序/requirements-dev.lock" in paths
        assert "NetworkLab-Core/源程序/环境及配置说明.md" in paths
        assert "NetworkLab-Core/可直接运行程序/环境及配置说明.md" in paths
        assert "NetworkLab-Core/可直接运行程序/examples/campus.json" in paths
        for name in ("services.project", "capture.project", "arp.experiment", "fragments.experiment"):
            assert f"NetworkLab-Core/可直接运行程序/examples/experiments/{name}.json" in paths
        assert "NetworkLab-Core/可直接运行程序/examples/protocols/arp.library.json" in paths
        assert "NetworkLab-Core/可直接运行程序/examples/protocols/request.case.json" in paths
        assert "NetworkLab-Core/可直接运行程序/examples/protocols/instruments.json" in paths
        assert not any(".venv" in n or "__pycache__" in n or "separate.json" in n
                       or n.endswith((".pyc", ".log")) for n in paths)
    with pytest.raises(FileExistsError):
        package._archive(runtime, source)


def test_integration_requires_three_deliverables_and_keeps_protocol_code_out_of_web_root(
        tmp_path, monkeypatch):
    root = tmp_path / "fixture"
    with pytest.raises(ValueError, match="protocols.*studio.*scenarios"):
        package._check_integration(root)
    for item in ("protocols/__init__.py", "protocols/host.py", "protocols/.local.json",
                 "scenarios/small.json", "studio/dist/index.html", "studio/dist/assets/app.js",
                 "studio/dist/.env", "studio/node_modules/pkg/dependency.js", "studio/package.json",
                 "studio/src/client.ts", "studio/dist/secrets.ini", "studio/dist/data.py"):
        path = root / Path(item)
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text("fixture", encoding="utf-8")
    with pytest.raises(ValueError, match="scenarios"):
        package._check_integration(root)
    examples = package.ROOT / "contracts/v1/examples"
    (root / "scenarios/run.json").write_bytes((examples / "run.completed.json").read_bytes())
    (root / "scenarios/small.json").write_bytes((examples / "direct.project.json").read_bytes())
    package._check_integration(root)
    monkeypatch.setattr(package, "ROOT", root)
    source = tmp_path / "stage"
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    package._source(Path(package.__file__).resolve().parents[1], source)
    for directory in ("protocols", "scenarios", "studio"):
        suffixes = package._WEB if directory == "studio" else package._BACKEND
        package._copy_tree(root / directory, source / directory, suffixes)
    package._runtime_assets(source, runtime, package.Bundle.INTEGRATED)
    assert (source / "studio/src/client.ts").is_file()
    assert not (source / "studio/dist").exists()
    assert not (source / "studio/node_modules").exists()
    assert (runtime / "_internal/protocols/host.py").is_file()
    assert not (runtime / "_internal/protocols/.local.json").exists()
    assert [key for key, _ in scenarios.projects(runtime / "scenarios")] == ["small.json"]
    assert not (runtime / "scenarios/run.json").exists()
    assert loads_json((runtime / "scenarios/small.json").read_text("utf-8")) == loads_json(
        (examples / "direct.project.json").read_text("utf-8"))
    public = runtime / "_internal/studio/dist"
    assert {p.relative_to(public).as_posix() for p in public.rglob("*") if p.is_file()} == {
        "index.html", "assets/app.js",
    }


def test_frozen_scenarios_are_beside_the_executable_not_in_the_working_directory(
        tmp_path, monkeypatch):
    from types import SimpleNamespace

    folder = tmp_path / "可直接运行程序"
    monkeypatch.setattr(scenarios, "sys", SimpleNamespace(
        frozen=True, executable=str(folder / "NetworkLab.exe")))
    assert scenarios.directory() == folder / "scenarios"


def test_protocol_package_runs_without_a_web_build_and_excludes_unrelated_files(tmp_path):
    fixture = tmp_path / "checkout"
    package._source(package.ROOT, fixture)
    mode = package.Bundle.PROTOCOLS
    with pytest.raises(ValueError, match="protocols.*scenarios"):
        package._check_integration(fixture, mode)
    for path in ("protocols/__init__.py", "tests/protocols/test_device.py", "studio/src/app.js"):
        file = fixture / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text("raise RuntimeError('packaging must not run this file')", encoding="utf-8")
    (fixture / "scenarios").mkdir()
    direct = fixture / "contracts/v1/examples/direct.project.json"
    (fixture / "scenarios/direct.json").write_bytes(direct.read_bytes())
    library = fixture / "contracts/v1/protocols/arp.library.json"
    for name in ("standard", "private"):
        (fixture / f"scenarios/{name}.library.json").write_bytes(library.read_bytes())
    package._check_integration(fixture, mode)
    with pytest.raises(ValueError, match="studio"):
        package._check_integration(fixture, package.Bundle.INTEGRATED)
    source, runtime = tmp_path / "src", tmp_path / "app"
    runtime.mkdir()
    package._source(fixture, source, mode)
    package._runtime_assets(source, runtime, mode)
    assert scenarios.standard_library(runtime / "scenarios") == loads_json(library.read_text("utf8"))
    assert not (runtime / "scenarios/private.library.json").exists()
    archive = package._archive(runtime, source, mode)
    assert archive.name == "NetworkLab-Protocols.zip"
    with ZipFile(archive) as opened:
        paths = set(opened.namelist())
        assert "NetworkLab-Protocols/源程序/tests/protocols/test_device.py" in paths
        assert "NetworkLab-Protocols/可直接运行程序/_internal/protocols/__init__.py" in paths
        assert "NetworkLab-Protocols/可直接运行程序/scenarios/direct.json" in paths
        assert not any("/studio/" in name for name in paths)
