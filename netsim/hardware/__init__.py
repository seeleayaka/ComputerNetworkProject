"""Physical interfaces, installed programs and observable state are separate.

Only fixed catalog resources are opened. A project is plain data, never a module.
"""
from copy import deepcopy
import json
from pathlib import Path

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts" / "v1"
DEVICE_TYPES = ("host", "switch", "router")


def catalog() -> dict:
    """Return a fresh public manifest. A link is not a device."""
    def read(path):
        return (CONTRACTS / path).read_text(encoding="utf-8")

    devices = {key: json.loads(read(f"devices/{key}.json")) for key in DEVICE_TYPES}
    return {"v": 1, "devices": devices, "link": json.loads(read("link.json"))}


def describe_node(project: dict, node_id: str, *, snapshot: dict | None = None) -> dict:
    """Inspect one node of a valid project, without executing any program.

    snapshot is an optional, already-replayed state from the same run, not the
    final metrics. Absent observations remain None instead of suggesting 'down'.
    """
    nodes = {n["id"]: n for n in project["nodes"]}
    node = nodes[node_id]
    profile = catalog()["devices"][node["type"]]
    state = snapshot["nodes"][node_id] if snapshot is not None else None
    from netsim.wire.library import effective_bindings

    library = project.get("protocols") or {}
    programs = {p["id"]: p for p in project.get("programs", []) + library.get("programs", [])}
    selected = effective_bindings(project, node)
    slots = profile["software"]["slots"]
    for slot in slots:
        program_id = selected.get(slot["id"])
        program = programs.get(program_id)
        slot["binding"] = None if program is None else {
            key: program[key] for key in ("id", "revision", "name")
        }

    connections = {}
    for link in project["links"]:
        for local, far in (("a", "b"), ("b", "a")):
            here = link[local]
            if here["nodeId"] == node_id:
                connections[here["portId"]] = {
                    "linkId": link["id"], "peer": deepcopy(link[far]),
                    "configuredUp": link["up"], "rateKbps": link["rateKbps"],
                    "delayMs": link["delayMs"],
                }
    return {
        "id": node_id,
        "type": node["type"],
        "label": profile["label"],
        "physical": {
            **profile["physical"],
            "ports": [
                {"config": deepcopy(port), "connection": connections.get(port["id"])}
                for port in node["ports"]
            ],
        },
        "software": profile["software"],
        "observables": {"tables": profile["tables"], "events": profile["events"]},
        "state": None if state is None else {
            key: deepcopy(state[key]) for key in ("ports", *profile["tables"])
        },
    }
