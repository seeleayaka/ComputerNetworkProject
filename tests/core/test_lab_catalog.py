"""Each published protocol can be replaced, disabled locally and restored."""
from copy import deepcopy
import json
from pathlib import Path

import pytest

from netsim.hardware import CONTRACTS
from netsim.wire import validate_message
from netsim.wire.lab import CATALOG, ENTRIES, REQUIRED, CARRIERS
from netsim.wire.library import DEVICE_ROLES
from netsim.wire.release import EXTENSIONS, reference
from tests.core.lab_cases import cases
from tests.core.test_lab import envelope, run


# Pick the first actual sender (or forwarding decision) in a reviewed experiment.
EXAMPLES = dict(line=4, ethernet=1, ppp=26, bridge=1, vlan=28, arp=25, ipv4=8, rip=10,
                icmp=27, udp=11, tcp=16, dns=12, http=17, mail=21, water=22, temperature=19)
ROLES = {"bridge": "forward", "dns": "initiator", "arp": "initiator", "icmp": "initiator", "vlan": "receive"}


def test_catalog_exposes_only_attached_implementations():
    builtin = set().union(*(set(roles) for roles in DEVICE_ROLES.values()))
    assert builtin.isdisjoint(EXTENSIONS)
    assert set(CATALOG) == set(EXAMPLES) == builtin.union(EXTENSIONS)
    for key, spec in ENTRIES.items():
        assert spec["purpose"] and spec["name"]
        assert spec["input"] in {"bits", "ethernet", "ppp", "arp", "timer", "flow"}
        assert not spec.get("callback") or key in builtin
        if "lower" in spec:
            assert spec["lower"] in CATALOG
        assert set(REQUIRED.get(key, []) + CARRIERS.get(key, [])) <= set(CATALOG)
        if key in EXTENSIONS:
            published = reference(key)
            assert published.id == key and published.layer == spec["layer"] and published.lower in CATALOG


def source_for(p, id_, role):
    if id_ in ("line", "dns"):
        path = CONTRACTS / "experiments" / (id_ + "-peer.experiment.json")
        lib = json.loads(path.read_bytes())["protocols"]
    elif id_ == "icmp":
        lib = p["protocols"]
    else:
        path = Path(__file__).resolve().parents[2] / "scenarios" / "standard.library.json"
        lib = json.loads(path.read_bytes())
    return next(x for x in lib["programs"] if x["id"] == lib["roles"][id_][role])


@pytest.mark.parametrize("protocol", sorted(CATALOG))
def test_version_cycle(protocol):
    p = next(value for name, value in cases() if int(name[:2]) == EXAMPLES[protocol])
    before = run(p)
    role = ROLES.get(protocol, "send")
    ext = next((x for x in p.get("extensions", []) if x["id"] == protocol), None)
    if ext:
        reference = next(x for x in ext["programs"] if x["id"] == ext[role])
        owner = ext
    else:
        reference = source_for(p, protocol, role)
        owner = p.setdefault("protocols", dict(format="python-lab-protocols", version=1, programs=[], roles={}))
    key = "user-" + protocol
    # Exercise a different Python class and constructor, keeping all public I/O unchanged.
    source = reference["source"] + "\n\nclass UserVersion(Program):\n    pass\n\nProgram = UserVersion\n"
    revision = dict(reference, id=key, source=source, revision=2)
    owner["programs"].append(revision)
    node = {"line": "A", "ethernet": "A", "bridge": "S1", "ppp": "R1", "vlan": "Left", "rip": "R1"}.get(
        protocol, p["flows"][0]["source"] if p["flows"] else "PC-A")
    device = next(n for n in p["nodes"] if n["id"] == node)
    original = deepcopy(device)
    field = "extensionRoles" if ext else "protocolRoles"
    device.setdefault(field, {})[protocol] = {role: key}
    validate_message(envelope(p))
    changed = run(p)
    selected = [e for e in changed["events"] if e["data"].get("programId") == key]
    assert selected and all(e["nodeId"] == node for e in selected)
    device[field][protocol][role] = None
    disabled = run(p)
    assert any(e["nodeId"] == node and e["data"].get("protocol") == protocol and e["data"].get("role") == role
               and (e["kind"] == "PROTOCOL_OFF" or e["kind"] == "EXTENSION" and e["data"]["programId"] is None)
               for e in disabled["events"])
    device.clear()
    device.update(original)
    assert run(p)["events"] == before["events"]
