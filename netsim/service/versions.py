"""Data-only exchange of a single program and explicit per-device assignments."""
from copy import deepcopy
from typing import Literal

from pydantic import Field

from netsim.hardware.signals import bindings, programs
from netsim.wire import LIMITS, WireError, validate_library, validate_project
from netsim.wire.calls import source_digests
from netsim.wire.common import Id, Model, check_size
from netsim.wire.library import DEVICE_ROLES
from netsim.wire.release import check_eligibility
from netsim.wire.workspace import fields, parse

from .files import _legacy_library
from .planning import check_snapshot


class Selection(Model):
    nodeId: Id
    protocol: Id
    role: Literal["send", "receive", "initiator", "responder", "forward"]
    programId: Id | None = None
    inherit: bool = False


class Changes(Model):
    assignments: list[Selection] = Field(min_length=1, max_length=512)


class Transfer(Model):
    programId: Id
    asId: Id | None = None


def _empty():
    return dict(format="python-lab-protocols", version=1, programs=[], roles={})


def _find(project, key):
    program = programs(project).get(key)
    if not program:
        raise WireError("/programId", "程序版本不存在")
    extension = next((x for x in project.get("extensions", []) if program in x["programs"]), None)
    return program, extension


def export_version(body):
    fields(body, ["snapshot", "programId"])
    snapshot = body["snapshot"]
    check_snapshot(snapshot)
    key = parse(Transfer, {"programId": body["programId"]}).programId
    project = snapshot["project"]
    program, item = _find(project, key)
    library = _empty()
    if item is None:
        version = deepcopy(program)
        if "slot" in version:
            version["protocol"] = version.pop("slot")
        library["programs"].append(version)
        validate_library(library)
        return library
    # Carry only the chosen revision and the referenced lower services.
    extensions = [dict(deepcopy(item), send=key, receive=key, programs=[deepcopy(program)])]
    index = {x["id"]: x for x in project["extensions"]}
    while extensions[-1]["lower"] in index:
        lower = index[extensions[-1]["lower"]]
        used = {lower["send"], lower["receive"]}
        versions = [deepcopy(p) for p in lower["programs"] if p["id"] in used]
        extensions.append(dict(deepcopy(lower), programs=versions))
    return dict(format="python-lab-library", version=1, protocols=library, extensions=extensions)


def import_version(body):
    fields(body, ["snapshot", "library", "programId"], ["asId"])
    choice = parse(Transfer, {k: body[k] for k in ("programId", "asId") if k in body})
    snapshot = deepcopy(body["snapshot"])
    check_snapshot(snapshot)
    library = body["library"]
    if (not isinstance(library, dict) or library.get("format") not in ("python-lab-protocols", "python-lab-library")
            or type(library.get("version")) is not int or library.get("version") != 1):
        raise WireError("/library", "需要 v1 协议库", "VERSION")
    check_size(library, LIMITS["maxInputBytes"])
    source = _legacy_library(library)
    check_eligibility(validate_project(source, for_run=False))
    program, item = _find(source, choice.programId)
    key = choice.asId or choice.programId
    project = snapshot["project"]
    updated = dict(program, id=key)
    existing = programs(project).get(key)
    protocol = item["id"] if item else program["protocol"]
    if existing:
        old, owner = _find(project, key)
        current = owner["id"] if owner else old.get("protocol", old.get("slot"))
        if (current != protocol or old["source"] != program["source"] or old["revision"] != program["revision"]
                or old.get("name") != program.get("name")):
            raise WireError("/asId", f"版本 {key} 同名异码或修订不同，请另存为新标识")
    elif item:
        target = next((x for x in project.get("extensions", []) if x["id"] == protocol), None)
        if not target:
            raise WireError("/library/extensions", "请先在目标网络选择该协议，导入程序不会启用协议")
        target["programs"].append(updated)
    else:
        if not project.get("protocols"):
            project["protocols"] = _empty()
        project["protocols"]["programs"].append(updated)
    check_snapshot(snapshot)
    check_eligibility(validate_project(project, for_run=False))
    return dict(snapshot=snapshot, programId=key, protocol=protocol, added=not bool(existing),
                sourceDigest=source_digests(project)[key], deployed=False)


def _set(node, protocol, role, field, item):
    roles = node.setdefault(field, {})
    choices = roles.setdefault(protocol, {})
    if item.inherit:
        choices.pop(role, None)
        if not choices:
            roles.pop(protocol)
        if not roles:
            node.pop(field)
    else:
        choices[role] = item.programId


def apply_versions(body):
    fields(body, ["snapshot", "assignments"])
    changes = parse(Changes, {"assignments": body["assignments"]})
    snapshot = deepcopy(body["snapshot"])
    check_snapshot(snapshot)
    project = snapshot["project"]
    old = bindings(project)
    nodes = {n["id"]: n for n in project["nodes"]}
    extensions = {x["id"]: x for x in project.get("extensions", [])}
    seen = set()
    for i, item in enumerate(changes.assignments):
        path = f"/assignments/{i}"
        key, protocol, role = item.nodeId, item.protocol, item.role
        if (key, protocol, role) in seen:
            raise WireError(path, "同一设备角色不能重复应用", nodeId=key)
        seen.add((key, protocol, role))
        if ("programId" in item.model_fields_set) == item.inherit:
            raise WireError(path, "指定 programId 或 inherit=true，两者只能选一个", nodeId=key)
        node = nodes.get(key)
        if not node:
            raise WireError(path + "/nodeId", "设备不存在", nodeId=key)
        field = "extensionRoles" if protocol in extensions else "protocolRoles"
        if field == "extensionRoles":
            device = "switch" if extensions[protocol]["lower"] == "bridge" else "host"
            allowed = ("send", "receive") if node["type"] == device else ()
        else:
            allowed = DEVICE_ROLES[node["type"]].get(protocol, ())
        if role not in allowed:
            raise WireError(path + "/role", "设备不支持该协议角色", nodeId=key)
        if item.programId is not None:
            version, owner = _find(project, item.programId)
            actual = owner["id"] if owner else version.get("protocol", version.get("slot"))
            if actual != protocol:
                raise WireError(path + "/programId", "版本与协议不符", nodeId=key)
            if "slot" in version:
                inherited = (project.get("protocols") or {}).get("roles", {}).get(protocol, {})
                if (protocol, role) not in (("rip", "receive"), ("bridge", "forward")) or role in inherited:
                    raise WireError(path, "原设备槽不能覆盖协议库角色，请先另存为协议库版本", nodeId=key)
                node.setdefault("bindings", {})[protocol] = item.programId
                item.inherit = True
        _set(node, protocol, role, field, item)
    check_snapshot(snapshot)
    check_eligibility(validate_project(project, for_run=False))
    # Scenes may have their own explicit bindings. Never rewrite those during deployment.
    warnings = [f"编排 {p['id']} 含独立设备设置，请以该编排的预检结果为准" for p in snapshot.get("plans", [])
                if any(key in p.get("devices", {}) for key, _, _ in seen)]
    return dict(snapshot=snapshot, before=old, after=bindings(project), warnings=warnings)
