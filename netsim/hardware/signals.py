"""Meter-neutral projections of measured fields and declared program readings."""
from collections import Counter
from itertools import chain

from netsim.wire.extensions import interface
from netsim.wire.lab import CATALOG, participants
from netsim.wire.library import DEVICE_ROLES, active_roles, effective_bindings
from netsim.wire.runtime import options

# Only direct measurements and counts over recorded lists belong here.
FIELDS = {
    "SEND": {"ttl": ("初始 TTL", ""), "ipBytes": ("原报长度", "B")},
    "DELIVER": {"ipBytes": ("交付长度", "B")},
    "TX": {"frameBytes": ("发送帧长", "B"), "queuedMs": ("排队", "ms"), "txMs": ("发送", "ms"),
           "delayMs": ("传播", "ms")},
    "RX": {"frameBytes": ("接收帧长", "B")},
    "WIRE_DROP": {"frameBytes": ("线上丢帧长度", "B")},
    "FORWARD": {"mtu": ("出口 MTU", "B")},
    "SPLIT": {"mtu": ("分片出口 MTU", "B")},
    "REASSEMBLED": {"payloadBytes": ("重组载荷", "B")},
    "ICMP": {"mtu": ("通告 MTU", "B")},
    "EXTENSION": {"delayMs": ("定时器延时", "ms")},
}
METRICS = {"advertised": "邻居通告", "interfaceCost": "接口代价", "candidate": "平台候选值",
           "decisionMetric": "程序返回"}
COMPATIBLE = {"number": ["value", "line", "bars"], "text": ["value"],
              "event": ["wave", "bits", "ranges", "sequence", "state"]}
TABLES = ("routes", "arp", "reassembly", "fdb")
EXTRA = {"SPLIT.fragments": ("本次产生的分片", "片"), "SWITCH.outputs": ("转发出口数", "个"),
         **{f"RIP_RX.{key}": (name, "跳") for key, name in METRICS.items()},
         "RIP_TX.metric": ("发出通告", "跳"), "ROUTE.metric": ("生效路由", "跳")}


def reading_catalog():
    fields = {f"{kind}.{key}": spec for kind, group in FIELDS.items() for key, spec in group.items()}
    fields.update(EXTRA)
    fields.update({f"*.{key}": ("表项数", "条") for key in TABLES})
    return dict(compatible=COMPATIBLE, fields={
        key: dict(name=name, type="number", unit=unit,
                  source="program" if key == "RIP_RX.decisionMetric" else "runtime")
        for key, (name, unit) in fields.items()
    })


def programs(project):
    """Inspect literal interface declarations only, never load Python modules."""
    library = project.get("protocols") or {}
    sources = chain(project.get("programs", []), library.get("programs", []),
                    *(x["programs"] for x in project.get("extensions", [])))
    return {p["id"]: p for p in sources}


def bindings(project):
    """Resolve per-device deployment before execution, respecting explicit stops."""
    result = []
    extensions = {x["id"]: x for x in project.get("extensions", [])}
    selected = participants(project["lab"]["enabled"]) if project.get("lab") else None
    for node in project["nodes"]:
        node_id = node["id"]
        roles = active_roles(project, node)
        legacy = effective_bindings(project, node)
        for protocol, supported in DEVICE_ROLES[node["type"]].items():
            if selected is not None and protocol not in selected:
                continue
            if protocol == "rip" and not options(project, node_id).get("rip", {}).get("enabled", True):
                continue
            for role in supported:
                choice = roles.get(protocol, {})
                version = choice.get(role)
                if role not in choice and (protocol, role) in (("rip", "receive"), ("bridge", "forward")):
                    version = legacy.get(protocol)
                mode = "program" if version else "disabled" if role in choice else "builtin"
                if (protocol, role) == ("rip", "receive") and not version and role not in choice:
                    mode = "unbound"
                result.append(dict(nodeId=node_id, protocol=protocol, role=role, programId=version, mode=mode))
        for protocol, item in extensions.items():
            if selected is not None and protocol not in selected:
                continue
            if item["lower"] == "bridge":
                if (node.get("vlan") or {}).get("protocol") != protocol:
                    continue
            elif node["type"] != "host":
                continue
            for role in ("send", "receive"):
                version = node.get("extensionRoles", {}).get(protocol, {}).get(role, item[role])
                result.append(dict(nodeId=node_id, protocol=protocol, role=role, programId=version,
                                   mode="program" if version else "disabled"))
    return result


def _values(kind, data):
    for field, (name, unit) in FIELDS.get(kind, {}).items():
        if data.get(field) is not None:
            yield field, name, unit, data[field], {}
    if kind == "SPLIT":
        yield "fragments", *EXTRA["SPLIT.fragments"], len(data["headersOut"]), {"portId": data["egress"]}
    elif kind == "SWITCH":
        yield "outputs", *EXTRA["SWITCH.outputs"], len(data["outputs"]), {}
    elif kind == "RIP_RX":
        for i, entry in enumerate(data["entries"]):
            for key, label in METRICS.items():
                if entry.get(key) is None:
                    continue
                extra = dict(entry=i, prefix=entry["prefix"])
                if key == "decisionMetric":
                    extra.update(programId=entry["programId"], source="program")
                yield key, label, "跳", entry[key], extra
    elif kind == "RIP_TX":
        for i, entry in enumerate(data["entries"]):
            yield "metric", *EXTRA["RIP_TX.metric"], entry["metric"], dict(entry=i, prefix=entry["prefix"])
    elif kind == "ROUTE" and data["after"] is not None:
        row = data["after"]
        yield "metric", *EXTRA["ROUTE.metric"], row["metric"], dict(prefix=row["prefix"], portId=row["portId"])
    for change in data.get("patch", []):
        key = change["path"].split("/")[-1]
        if key in TABLES:
            yield key, "表项数", "条", len(change["value"]), {}


def _read(event, key, name, unit, value, **attrs):
    sample = {k: event[k] for k in ("seq", "tMs", "traceId", "nodeId", "portId")}
    sample.update(kind=event["kind"], source="runtime", key=key, name=name, unit=unit, value=value,
                  meters=list(COMPATIBLE["number" if type(value) in (int, float) else "text"]), programId=None)
    sample.update(attrs)
    return sample


def _samples(events, specs):
    for e in events:
        d, kind = e["data"], e["kind"]
        for key, name, unit, value, extra in _values(kind, d):
            yield _read(e, f"{kind}.{key}", name, unit, value, **extra)
        rows = d["entries"] if kind == "RIP_RX" else [d]
        for i, row in enumerate(rows):
            for key, value in (row.get("observations") or {}).items():
                version = row.get("programId")
                spec = specs.get((version, key))
                if spec is None:
                    # A standalone historical message does not declare units.
                    continue
                extra = {"entry": i, "prefix": row["prefix"]} if kind == "RIP_RX" else {}
                yield _read(e, f"reading.{version}.{key}", spec.name, spec.unit, value,
                            source="program", programId=version, **extra)


def _status(selected, counts, node, version, key, capture):
    if (node, version) not in selected:
        return "notParticipating"
    if not capture:
        return "notCollected"
    return "measured" if counts[node, version, key] else "noSamples"


def collect(project, result, events, node, offset, limit):
    sources = programs(project) if project else {}
    specs = {(version, signal.key): signal for version, program in sources.items()
             for signal in interface(program["source"]).signals}
    capture = result.get("sourceDigests") is not None
    samples, counts, total = [], Counter(), 0
    for row in _samples(events, specs):
        if offset <= total < offset + limit:
            samples.append(row)
        total += 1
        if row["source"] == "program":
            counts[row["nodeId"], row["programId"], row["key"]] += 1
    selected = {(item["nodeId"], item["programId"]) for item in bindings(project)
                if item["programId"]} if project else set()
    declared = []
    for owner in ([node] if node else result["initial"]["nodes"]):
        for (version, name), spec in specs.items():
            key = f"reading.{version}.{name}"
            status = _status(selected, counts, owner, version, key, capture)
            if status != "notParticipating" or node:
                declared.append(dict(nodeId=owner, programId=version, key=key, name=spec.name,
                                     unit=spec.unit, type=spec.type, status=status,
                                     samples=counts[owner, version, key] if status in ("measured", "noSamples") else None))
    lab = result.get("lab")
    selected_protocols = participants(lab["enabled"]) if lab else None
    return dict(readings=samples, signals=declared,
                page=dict(total=total, offset=offset, nextOffset=offset + limit if offset + limit < total else None),
                capture=dict(inputs=capture, builtins=bool(result.get("captureBuiltins")), declarations=bool(project),
                             participating=[key for key in CATALOG if key in selected_protocols]
                             if selected_protocols is not None else None))
