"""Read-only file conversions. No caller paths, executable imports or implicit saves."""
from copy import deepcopy

from netsim.hardware.observe import verify_project
from netsim.hardware.signals import programs
from netsim.wire import (WireError, validate_experiment, validate_library, validate_message,
                         validate_project, validate_study)
from netsim.wire.calls import annotated_digest
from netsim.wire.common import check_size
from netsim.wire.project import Project
from netsim.wire.release import check_eligibility
from netsim.wire.workspace import MAX_RECORD, RecordFile, Snapshot, TopologyFile, fields, parse

from .planning import DEFAULTS, check_snapshot, materialize, prepare, review_plans


def topology(body):
    fields(body, ["project"])
    project = body["project"]
    validate_project(project, for_run=False)
    nodes = []
    for n in project["nodes"]:
        ports = [{k: port[k] for k in ("id", "medium", "mtu", "mac")} for port in n["ports"]]
        nodes.append(dict(id=n["id"], type=n["type"], x=n["x"], y=n["y"], ports=ports))
    result = dict(format="netlab-topology", version=2, nodes=nodes, links=deepcopy(project["links"]))
    parse(TopologyFile, result)
    return result


def _from_topology(file):
    parse(TopologyFile, file)
    nodes = deepcopy(file["nodes"])
    for node in nodes:
        for port in node["ports"]:
            port.update(ip=None, bits=None, gateway=None)
    project = dict(format="python-lab", version=1, nodes=nodes, links=deepcopy(file["links"]),
                   settings=dict(DEFAULTS), flows=[], actions=[], runtime=dict(addressing="explicit"))
    return dict(format="netlab-snapshot", version=2, project=project, plans=[])


def _separate_inputs(item):
    lab = item.get("lab")
    if lab:
        item["inputs"], lab["inputs"] = lab["inputs"], []


def migrate(project):
    """Lift a v1 active schedule and all saved scenes without editing the original."""
    validate_project(project, for_run=False)
    return _snapshot(project)


def _snapshot(project):
    base = deepcopy(project)
    scenes = base.pop("scenes", [])
    if base.get("runtime") is None:
        base["runtime"] = dict(addressing="legacy")
    active = dict(id="current", name="原工程输入")
    if "controls" in base["runtime"]:
        active["controls"] = base["runtime"].pop("controls")
    for key in ("flows", "actions"):
        active[key], base[key] = base[key], []
    if base.get("lab"):
        active["inputs"], base["lab"]["inputs"] = base["lab"]["inputs"], []
    if "dropOnce" in base["settings"]:
        active.setdefault("controls", []).append(dict(kind="fragment", **base["settings"].pop("dropOnce")))
    plans = [active]
    for i, scene in enumerate(scenes, 1):
        # A v1 scene without lab/objective clears the corresponding project fields.
        scene.setdefault("lab", None)
        scene.setdefault("objective", None)
        scene.setdefault("roles", {})
        _separate_inputs(scene)
        plans.append(dict(id=f"scene{i}", **scene))
    return dict(format="netlab-snapshot", version=2, project=base, plans=plans)


def verify_pair(project, message, *, required=True):
    validate_project(project)
    validate_message(message)
    if message.get("type") != "run.completed":
        raise WireError("/message", "需要完整的 run.completed 消息")
    result = message["payload"]
    try:
        verify_project(project, result, require_digest=required)
    except WireError as exc:
        if (required or project.get("runtime") is not None or exc.path != "/message/payload/inputDigest"
                or result.get("inputDigest") != annotated_digest(project)):
            raise
        # Preserve the original message. Never promote an annotated v1 digest
        # to a current input identity or permit it to back a new record.
        return dict(result, inputDigest=None)
    return result


def _record_project(data):
    check_size(data, MAX_RECORD)
    parse(RecordFile, data)
    if not data["name"].strip():
        raise WireError("/name", "请填写记录名称")
    project = materialize(data["request"])
    if data["request"].get("variation"):
        project = prepare(data["request"])["project"]
    verify_pair(project, data["message"])
    return project


def record(body):
    fields(body, ["request", "message", "name"], ["note"])
    data = dict(format="netlab-record", version=2, **body)
    data.setdefault("note", "")
    _record_project(data)
    return deepcopy(data)


def _review(data, warnings):
    try:
        check_eligibility(validate_project(data, for_run=False))
    except WireError as exc:
        warnings.append(f"{exc.path or '/'} · {exc.message}")
        return False
    return True


def _legacy_library(file):
    if file["format"] == "python-lab-protocols":
        validate_library(file)
        library, extensions = file, []
    else:
        fields(file, ["format", "version", "protocols", "extensions"])
        library, extensions = file["protocols"], file["extensions"]
        validate_library(library)
    return dict(format="python-lab", version=1, nodes=[], links=[], settings=dict(DEFAULTS),
                protocols=library, extensions=extensions, flows=[], actions=[])


def _old_binding_error(exc):
    return exc.code == "INVALID_PROJECT" and any(
        key in (exc.path or "").split("/") for key in ("bindings", "roles", "protocolRoles", "extensionRoles"))


def _open_snapshot(snapshot, reply):
    warnings = reply["warnings"]
    try:
        check_snapshot(snapshot)
    except WireError as exc:
        if not _old_binding_error(exc):
            raise
        parse(Snapshot, snapshot)
        warnings.append(f"{exc.path} · {exc.message}")
        reply.update(snapshot=snapshot, readOnly=True, planChecks=[])
        return
    checks = review_plans(snapshot)
    for item in checks:
        if not item["ready"]:
            warnings.append(f"编排 {item['planId']} · {item['path'] or '/'} · {item['message']}")
    reply.update(snapshot=snapshot, planChecks=checks, readOnly=not _review(snapshot["project"], warnings))


def open_file(body):
    fields(body, ["file"])
    file = body["file"]
    if not isinstance(file, dict):
        raise WireError("/file", "请提交 JSON 文件对象")
    version, kind = file.get("version"), file.get("format")
    warnings = []
    reply = dict(readOnly=False, warnings=warnings)
    if kind in ("netlab-topology", "netlab-snapshot"):
        snapshot = _from_topology(file) if kind == "netlab-topology" else deepcopy(file)
        reply.update(kind=kind[7:])
        _open_snapshot(snapshot, reply)
    elif kind == "netlab-record":
        project = _record_project(file)
        reply.update(kind="record", readOnly=True, project=project, message=file["message"],
                     name=file["name"], note=file.get("note", ""), request=file["request"],
                     canRecompute=_review(project, warnings))
    elif kind is None and file.get("type") == "run.completed":
        validate_message(file)
        warnings.append("原始回放缺少冻结工程，无法确认起点和版本")
        reply.update(kind="replay", readOnly=True, canRecompute=False, message=file)
    elif type(version) is not int or version != 1:
        raise WireError("/file/version", "文件版本不兼容", "VERSION")
    elif kind == "python-lab":
        try:
            snapshot = migrate(file)
        except WireError as exc:
            if not _old_binding_error(exc):
                raise
            parse(Project, file)
            snapshot = _snapshot(file)
        if snapshot["project"]["runtime"].get("addressing") == "legacy":
            warnings.append("旧工程按原版规则自动装配地址、网段与网关，保留原采集设置")
        reply.update(kind="snapshot", planId="current")
        _open_snapshot(snapshot, reply)
    elif kind == "python-lab-replay":
        fields(file, ["format", "version", "project", "message"])
        project, message = file["project"], file["message"]
        try:
            result = verify_pair(project, message, required=False)
        except WireError as exc:
            if not _old_binding_error(exc):
                raise
            parse(Project, project)
            validate_message(message)
            if message["type"] != "run.completed":
                raise WireError("/message", "历史回放需要完整的结果消息") from None
            warnings.append(f"{exc.path} · {exc.message}，只展示独立回放")
            return dict(reply, kind="replay", readOnly=True, message=message, unpairedProject=project,
                        verifiedInput=False, canRecompute=False)
        if not message["payload"].get("inputDigest"):
            warnings.append("历史回放无输入摘要，只能查看，无法确认全部起点")
        elif not result.get("inputDigest"):
            warnings.append("此版历史摘要包含研究标注，仅供查看，请使用原工程重新运行后再作对照")
        reply.update(kind="replay", readOnly=True, project=project, message=message,
                     verifiedInput=bool(result.get("inputDigest")),
                     canRecompute=bool(result.get("inputDigest")) and _review(project, warnings))
    elif kind in ("python-lab-library", "python-lab-protocols"):
        project = _legacy_library(file)
        reply.update(kind="library", file=file, readOnly=not _review(project, warnings))
    elif kind in ("python-lab-experiment", "python-lab-study"):
        validator = validate_experiment if kind == "python-lab-experiment" else validate_study
        validator(file)
        reply.update(kind=kind.split("-")[-1], file=file, readOnly=True)
    else:
        raise WireError("/file/format", "无法识别文件类型", "VERSION")
    return reply


def _ends(link):
    return frozenset((end["nodeId"], end["portId"]) for end in (link["a"], link["b"]))


def _check_targets(plan, before, after):
    """Match referenced endpoints, including the peer of each named port."""
    nodes = {n["id"]: n for n in before["nodes"]}
    targets = {n["id"]: n for n in after["nodes"]}
    old_links = {link["id"]: _ends(link) for link in before["links"]}
    new_links = {link["id"]: _ends(link) for link in after["links"]}
    old_cables = {port: key for key, ends in old_links.items() for port in ends}
    new_cables = {port: key for key, ends in new_links.items() for port in ends}

    def check_link(key):
        if key and (key not in old_links or new_links.get(key) != old_links[key]):
            raise WireError("/source/project/links", f"链路 {key} 的端点不匹配")

    def check_device(key, pid=None, *, endpoint=False):
        if key not in nodes or key not in targets or nodes[key]["type"] != targets[key]["type"]:
            raise WireError("/source/project/nodes", "目标设备不存在或类型不符", nodeId=key)
        if pid is None and endpoint and len(nodes[key]["ports"]) == 1:
            pid = nodes[key]["ports"][0]["id"]
        if pid is None:
            return
        original, current = ({p["id"]: p["medium"] for p in n["ports"]} for n in (nodes[key], targets[key]))
        if pid not in original or original[pid] != current.get(pid):
            raise WireError("/source/project/nodes", f"端口 {key} · {pid} 不存在或介质不符", nodeId=key)
        cable = old_cables.get((key, pid))
        if new_cables.get((key, pid)) != cable:
            raise WireError("/source/project/links", f"端口 {key} · {pid} 接线不匹配", nodeId=key)
        check_link(cable)

    for key, overrides in plan.get("devices", {}).items():
        check_device(key)
        for pid in (overrides.get("vlan") or {}).get("ports", {}):
            check_device(key, pid)
    for group in ("actions", "controls", "inputs", "flows"):
        for item in plan.get(group, []):
            if group == "flows":
                for role in ("source", "target"):
                    check_device(item[role], item.get(role + "PortId"), endpoint=True)
            for ref in (item, item.get("when") or {}):
                check_link(ref.get("linkId"))
                if ref.get("nodeId"):
                    check_device(ref["nodeId"], ref.get("portId"))


def version_identities(project):
    """Compare the same version across device slots, libraries and extension packs."""
    owners = {p["id"]: item["id"] for item in project.get("extensions", []) for p in item["programs"]}
    return {key: (owners.get(key) or p.get("protocol") or p.get("slot"), p["revision"], p["name"], p["source"])
            for key, p in programs(project).items()}


def _binding_changes(origin, result, installed):
    def index(rows):
        return {(row["nodeId"], row["protocol"], row["role"]): dict(mode=row["mode"], programId=row["programId"])
                for row in rows}

    before, after = index(origin["bindings"]), index(result["bindings"])
    for key in sorted(before.keys() | after.keys()):
        source, target = before.get(key), after.get(key)
        if source == target:
            continue
        version = source and source["programId"]
        yield dict(nodeId=key[0], protocol=key[1], role=key[2], source=source, target=target,
                   missingVersion=version if version and version not in installed else None)


def import_plan(body):
    fields(body, ["snapshot", "source", "planId"])
    source, snapshot = body["source"], deepcopy(body["snapshot"])
    check_snapshot(source)
    check_snapshot(snapshot)
    key = body["planId"]
    candidate = next((item for item in source.get("plans", []) if item["id"] == key), None)
    if candidate is None:
        raise WireError("/planId", "编排不存在")
    plans = snapshot.setdefault("plans", [])
    if any(item["id"] == key or item["name"] == candidate["name"] for item in plans):
        raise WireError("/planId", "编排标识或名称冲突，请另存后再导入")
    before, after = source["project"], snapshot["project"]
    _check_targets(candidate, before, after)
    dest = version_identities(after)
    for version, identity in version_identities(before).items():
        if version in dest and identity != dest[version]:
            raise WireError("/source/project", f"版本 {version} 同名异码或修订信息冲突，请先另存为新版本")
    origin = prepare(dict(snapshot=source, planId=key))
    plans.append(deepcopy(candidate))
    result = prepare(dict(snapshot=snapshot, planId=key))
    warnings = list(result["warnings"])
    changes = list(_binding_changes(origin, result, dest))
    missing = sorted({item["missingVersion"] for item in changes if item["missingVersion"]})
    if changes:
        warnings.append(f"{len(changes)} 个设备角色的绑定不同，请核对后决定是否采用该编排")
    if missing:
        warnings.append("目标网络缺少来源版本 " + "、".join(missing) + "，可取消或先导入对应版本")
    if origin["inputDigest"] != result["inputDigest"]:
        warnings.append("目标网络与来源网络的有效配置不同，请检查设备绑定、地址和运行设置")
    return dict(snapshot=snapshot, warnings=warnings, bindingChanges=changes, sourceBindings=origin["bindings"],
                targetBindings=result["bindings"])
