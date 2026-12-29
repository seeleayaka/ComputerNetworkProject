"""Local, source-free plans, paired with projects from the same installation."""
from pathlib import Path
import re

from netsim import study
from netsim.wire import WireError
from netsim.wire.files import read_json


def presets(root: Path, *, selected=None):
    # Enumerate real filenames first. A request ID is only ever compared to
    # discovered IDs and is never interpolated into an input path.
    folder = root / "studies"
    if any(not p.is_dir() or p.is_symlink() or p.is_junction() for p in (root, folder)):
        return
    for path in sorted(folder.glob("*.study.json")):
        key = path.name.removesuffix(".study.json")
        if (selected is not None and selected != key) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key):
            continue
        source = root / (key + ".project.json")
        if path.is_symlink() or source.is_symlink():
            continue
        try:
            item = read_json(path)
            study.plan(dict(project=read_json(source), study=item))
        except WireError:
            continue
        yield key, source.name, item
