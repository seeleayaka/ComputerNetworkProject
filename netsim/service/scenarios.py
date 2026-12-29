"""Read-only course projects from the installation's scenarios directory."""
from pathlib import Path
import sys

from netsim.core.topology import assemble
from netsim.hardware import CONTRACTS
from netsim.wire import WireError, validate_library
from netsim.wire.files import read_json


def directory() -> Path:
    # In a PyInstaller bundle the editable JSON sits next to the executable.
    root = Path(sys.executable).parent if getattr(sys, "frozen", False) else CONTRACTS.parents[1]
    return root / "scenarios"


def standard_library(root: Path):
    """Only publish the reviewed preset filename, never arbitrary library paths."""
    path = root / "standard.library.json"
    if not root.is_dir() or root.is_symlink() or root.is_junction() or path.is_symlink():
        return None
    try:
        data = read_json(path)
        validate_library(data)
        return data
    except WireError:
        return None


def projects(root: Path, *, selected: str | None = None):
    """Yield only v1 inputs. Never turn a caller-supplied name into a local path."""
    if not root.is_dir() or root.is_symlink() or root.is_junction():
        return
    for folder, dirs, files in root.walk():
        dirs[:] = sorted(name for name in dirs
                         if not name.startswith(".") and name not in {"node_modules", "__pycache__", "build", "dist"}
                         and not (folder / name).is_symlink() and not (folder / name).is_junction())
        for name in sorted(files):
            if name.startswith(".") or not name.lower().endswith(".json") or name.endswith(".library.json"):
                continue
            path = folder / name
            key = path.relative_to(root).as_posix()
            if selected is not None and key != selected:
                continue
            if path.is_symlink() or path.is_junction():
                continue
            try:
                project = read_json(path)
                assemble(project)
            except WireError:
                # A draft, replay, or unrelated JSON must not become a preset.
                continue
            yield key, project
