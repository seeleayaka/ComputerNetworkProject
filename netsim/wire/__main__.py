"""Generate the standalone v1 schemas, or compare without writing."""

import argparse
import json
from pathlib import Path

from netsim.api import protocol_catalog

from .library import DEVICE_ROLES, ProtocolLibrary
from .extensions import Interface
from .experiment import Experiment, Reference
from .message import MESSAGE
from .project import Project
from .lab import RELEASE
from .release import EXTENSIONS
from .study import Study
from .workspace import Prepare, RecordFile, Snapshot, TopologyFile

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts" / "v1"


def schemas():
    for name, model in (("project", Project.model_json_schema), ("message", MESSAGE.json_schema),
                        ("interface", Interface.model_json_schema),
                        ("protocols", ProtocolLibrary.model_json_schema),
                        ("experiment", Experiment.model_json_schema), ("reference", Reference.model_json_schema),
                        ("study", Study.model_json_schema)):
        schema = {"$schema": "https://json-schema.org/draft/2020-12/schema", **model()}
        yield CONTRACTS / f"{name}.schema.json", json.dumps(schema, indent=2, ensure_ascii=False) + "\n"
    for name, model in (("topology", TopologyFile), ("snapshot", Snapshot), ("prepare", Prepare),
                        ("record", RecordFile)):
        schema = {"$schema": "https://json-schema.org/draft/2020-12/schema", **model.model_json_schema()}
        if model is RecordFile:
            schema["properties"]["message"] = {"$ref": "../v1/message.schema.json",
                                                "properties": {"type": {"const": "run.completed"}}}
        yield CONTRACTS.parent / "v2" / f"{name}.schema.json", json.dumps(schema, indent=2, ensure_ascii=False) + "\n"


def examples():
    folder = CONTRACTS / "protocols"
    programs = [
        dict(id=key, protocol="arp", name=name, revision=1, source=(folder / file).read_text("utf-8"))
        for key, name, file in (("arp-v1", "ARP 查询与应答", "arp.py"),
                                ("quiet-v1", "静默接收", "arp-quiet.py"))
    ]
    for name, responder in (("arp", "arp-v1"), ("quiet", "quiet-v1")):
        library = dict(format="python-lab-protocols", version=1, programs=programs,
                       roles={"arp": dict(initiator="arp-v1", responder=responder)})
        yield folder / f"{name}.library.json", json.dumps(library, indent=2, ensure_ascii=False) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Fail if a schema is missing or out of date.")
    check = parser.parse_args().check
    catalog = CONTRACTS / "protocol-catalog.json", json.dumps(protocol_catalog(), indent=2, ensure_ascii=False) + "\n"
    release = {**RELEASE, "deviceRoles": DEVICE_ROLES, "extensions": EXTENSIONS}
    lab = CONTRACTS / "lab-catalog.json", json.dumps(release, indent=2, ensure_ascii=False) + "\n"
    for path, content in (*schemas(), catalog, lab, *examples()):
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != content:
                raise SystemExit(f"Regenerate {path.name} with python -m netsim.wire")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8", newline="\n")
        print(f"{'checked' if check else 'wrote'} {path.name}")


if __name__ == "__main__":
    main()
