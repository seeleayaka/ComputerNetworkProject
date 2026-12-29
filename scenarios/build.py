"""Rebuild the editable, self-contained JSON inputs from reviewed sources."""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent
ROOT = OUT.parent


def program(name, slot):
    return dict(id=name + "-v1", slot=slot, name=name, revision=1,
                source=(ROOT / "protocols" / (name + ".py")).read_text("utf8"))


def save(name, project):
    (OUT / (name + ".project.json")).write_text(
        json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf8", newline="\n")


def lan():
    project = json.loads((ROOT / "contracts/v1/examples/lan3.project.json").read_text("utf8"))
    project["programs"] = [program(name, "bridge") for name in ("bridge", "flood")]
    for strategy in ("bridge", "flood"):
        for node in project["nodes"]:
            if node["type"] == "switch":
                node["bindings"]["bridge"] = strategy + "-v1"
        save("lan3" if strategy == "bridge" else "lan3-flood", project)


if __name__ == "__main__":
    lan()
