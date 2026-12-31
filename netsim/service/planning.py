"""Resolve one editable snapshot to one independent, bounded execution input."""
from copy import deepcopy

from netsim.core.plan import plan
from netsim.hardware.signals import bindings, reading_catalog
from netsim.study.variables import variables
from netsim.wire import LIMITS, WireError, validate_project
from netsim.wire.calls import input_digest, source_digests
from netsim.wire.common import check_size
from netsim.wire.extensions import LAYERS
from netsim.wire.lab import CATALOG, RELEASE, REQUIRED
from netsim.wire.library import DEVICE_ROLES
from netsim.wire.release import check_eligibility, published_interfaces
from netsim.wire.runtime import PARAMETERS, configurations
from netsim.wire.study import MAX_ROWS, Sweep
from netsim.wire.workspace import MAX_DRAFT, MAX_PLANS, Prepare, Snapshot, fields, parse

DEFAULTS = dict(periodMs=2000, warmupMs=0, coldArp=True, captureInputs=True, captureBuiltins=True)


def catalog():
    data = dict(version=2, protocols=RELEASE["entries"], layers=CATALOG, requires=REQUIRED,
                carriers=RELEASE["carriers"], deviceRoles=DEVICE_ROLES, meters=RELEASE["meters"],
                interfaces=published_interfaces(), readings=reading_catalog(),
                parameters=PARAMETERS, controls=["link", "fragment", "tcp", "port", "direction", "protocol", "arpClear"],
                limits=dict(LIMITS, maxPlans=MAX_PLANS, maxDraftBytes=MAX_DRAFT, maxGroups=MAX_ROWS,
                            maxEndMs=90_000, maxControls=512))
    return deepcopy(data)


def check_snapshot(raw, *, validated=False):
    check_size(raw, MAX_DRAFT)
    if not validated:
        parse(Snapshot, raw)
    project = raw["project"]
    if (project["actions"] or project["flows"] or (project.get("lab") or {}).get("inputs")
            or project.get("scenes") or project["settings"].get("dropOnce")
            or (project.get("runtime") or {}).get("controls")):
        raise WireError("/snapshot/project", "请将输入和故障放入编排或本轮临时操作")
    ids = set()
    for i, item in enumerate(raw.get("plans", [])):
        if item["id"] in ids:
            raise WireError(f"/snapshot/plans/{i}/id", "编排标识重复")
        ids.add(item["id"])
        if not item["name"].strip():
            raise WireError(f"/snapshot/plans/{i}/name", "编排名称不能为空")
        if (item.get("lab") or {}).get("inputs"):
            raise WireError(f"/snapshot/plans/{i}/lab/inputs", "请将输入放入编排的 inputs")
    validate_project(project, for_run=False)


def _overlay(project, item):
    for key in ("settings", "objective", "lab"):
        if key in item:
            if item[key] is not None:
                project[key] = deepcopy(item[key])
            elif key != "settings":
                project.pop(key, None)
    nodes = {n["id"]: n for n in project["nodes"]}
    for key, device in item.get("devices", {}).items():
        if key not in nodes:
            raise WireError(f"/devices/{key}", "编排引用的设备不存在", nodeId=key)
        node = nodes[key]
        for field in ("bindings", "protocolRoles", "extensionRoles", "vlan"):
            if device.get(field) is not None:
                node[field] = deepcopy(device[field])
            else:
                node.pop(field, None)
    if "roles" in item:
        if project.get("protocols"):
            project["protocols"]["roles"] = deepcopy(item["roles"])
        elif item["roles"]:
            raise WireError("/roles", "编排引用的协议库不存在")
    extensions = {x["id"]: x for x in project.get("extensions", [])}
    for key, choice in item.get("versions", {}).items():
        if key not in extensions:
            raise WireError(f"/versions/{key}", "编排引用的扩展不存在")
        extensions[key].update(choice)


def _controls(project, commands):
    for i, command in enumerate(commands):
        data = dict(command)
        kind = data.pop("kind")
        path = f"/controls/{i}"
        if kind == "link":
            project["actions"].append(data)
        elif kind == "fragment":
            if "dropOnce" in project["settings"]:
                raise WireError(path, "一轮只能指定一个丢片目标，请分轮复测")
            project["settings"]["dropOnce"] = data
        elif kind == "tcp":
            flow = next((f for f in project["flows"] if f["id"] == data["flowId"]), None)
            traffic = (flow or {}).get("traffic") or {}
            if traffic.get("kind") != "extension" or "fault" in traffic:
                raise WireError(path, "需要已有 TCP 业务，且同一流不能重复设置故障")
            traffic["fault"] = data["fault"]
        else:
            project["runtime"].setdefault("controls", []).append(deepcopy(command))


def _minimum_lab(project, inputs):
    """Choose carriers only when the caller supplied no explicit layer selection."""
    chosen = set()
    ports = {(n["id"], p["id"]): p["medium"] for n in project["nodes"] for p in n["ports"]}
    for task in inputs:
        kind = task["body"]["kind"]
        if kind == "raw":
            kind = ports.get((task["nodeId"], task["portId"]), "ethernet")
        chosen.add("line" if kind == "bits" else kind)
    extensions = {x["id"]: x["lower"] for x in project.get("extensions", [])}
    for flow in project["flows"]:
        traffic = flow.get("traffic") or {}
        key = traffic.get("protocol") if traffic.get("kind") == "extension" else traffic.get("kind", "udp")
        seen = set()
        while key in extensions and key not in seen:
            seen.add(key)
            chosen.add(key)
            key = extensions[key]
        key = "icmp" if key == "echo" else key
        chosen.add(key)
        if key in ("dns", "udp"):
            chosen.add("udp")
        if key in ("dns", "udp", "icmp", "ipv4"):
            chosen.add("ipv4")
    runtime = project["runtime"]
    if runtime.get("ripDefaultEnabled") or any(d.get("rip", {}).get("enabled") for d in runtime.get("devices", {}).values()):
        # An inferred stack must not start RIP on routers the user never selected.
        runtime.setdefault("ripDefaultEnabled", False)
        chosen.add("rip")
    commands = project["runtime"].get("controls", [])
    if any(item["kind"] == "arpClear" for item in commands):
        chosen.add("arp")
    if "ipv4" in chosen:
        if "ethernet" in ports.values():
            chosen.update(("arp", "ethernet"))
        if "ppp" in ports.values():
            chosen.add("ppp")
    if "arp" in chosen:
        chosen.add("ethernet")
    if "ethernet" in chosen and any(n["type"] == "switch" for n in project["nodes"]):
        chosen.add("bridge")
        if any(n.get("vlan") for n in project["nodes"]):
            chosen.add("vlan")
    for key in tuple(chosen):
        chosen.update(REQUIRED.get(key, []))
    if not chosen:
        chosen.add("line")
    if chosen - CATALOG.keys():
        raise WireError("/lab/enabled", "输入需要未发布的协议")
    layer = max((CATALOG[key] for key in chosen), key=LAYERS.index)
    last = max([0] + [item["startMs"] + (item["count"] - 1) * item["intervalMs"]
                      for item in inputs + project["flows"]] +
               [item["tMs"] for item in project["actions"] + commands])
    return dict(layer=layer, enabled=[k for k in CATALOG if k in chosen], inputs=[],
                endMs=min(90_000, max(3000, last + 2500)))


def materialize(body):
    parse(Prepare, body)
    snapshot = body["snapshot"]
    check_snapshot(snapshot, validated=True)
    selected = {}
    if body.get("planId") is not None:
        selected = next((item for item in snapshot.get("plans", []) if item["id"] == body["planId"]), None)
        if selected is None:
            raise WireError("/planId", "编排不存在")
    return _compose(snapshot["project"], selected, body.get("temporary", {}))


def _compose(base, selected, temporary):
    project = deepcopy(base)
    _overlay(project, selected)
    operations = (selected, temporary)
    inputs = [deepcopy(t) for op in operations for t in op.get("inputs", [])]
    for key in ("flows", "actions"):
        project[key] = [deepcopy(t) for op in operations for t in op.get(key, [])]
    if project.get("runtime") is None:
        project["runtime"] = {"addressing": "explicit"}
    _controls(project, [t for op in operations for t in op.get("controls", [])])
    if project["runtime"].get("addressing", "explicit") == "explicit":
        settings = project["settings"]
        settings.setdefault("captureInputs", True)
        settings.setdefault("captureBuiltins", settings["captureInputs"])
        if not project.get("lab"):
            project["lab"] = _minimum_lab(project, inputs)
    if project.get("lab"):
        project["lab"]["inputs"] = inputs
    elif inputs:
        raise WireError("/lab", "请为原生输入明确设置实验协议与观察窗口")
    return project


def review_plans(snapshot):
    """Keep incomplete drafts intact and point each failure at its own plan."""
    checks = []
    for item in snapshot.get("plans", []):
        try:
            project = _compose(snapshot["project"], item, {})
            preview, _ = _preflight(project)
        except WireError as exc:
            checks.append(dict(planId=item["id"], ready=False, code=exc.code, path=exc.path,
                               nodeId=exc.nodeId, message=exc.message))
        else:
            checks.append(dict(planId=item["id"], ready=True, warnings=preview["warnings"]))
    return checks


def _derive(project, variable, value, index=None):
    option = next((v for v in variables(project) if v.id == variable), None)
    if not option:
        raise WireError("/variation/variable", "请在当前网络可用参数中选择变量")
    try:
        return option.derive(project, value, index or 0)
    except WireError as exc:
        path = "/variation/value" if index is None else f"/values/{index}"
        raise WireError(path, exc.message, exc.code, exc.nodeId) from None


def _preflight(project):
    size = check_size(dict(v=1, type="run.start", runId="x" * 128,
                           payload=dict(project=project, trusted=True)), LIMITS["maxInputBytes"])
    check_eligibility(validate_project(project))
    return plan(project), size


def _inspect(project):
    preview, size = _preflight(project)
    lab = project.get("lab") or {}
    tasks = [*project["flows"], *lab.get("inputs", [])]
    budget = dict(activeInputs=sum(t["count"] for t in tasks), endMs=lab.get("endMs"),
                  requestBytes=size, captureInputs=project["settings"].get("captureInputs", False),
                  captureBuiltins=project["settings"].get("captureBuiltins", False))
    return dict(project=project, inputDigest=input_digest(project), plan=preview,
                bindings=bindings(project), sourceDigests=source_digests(project),
                configurations=configurations(project), budget=budget,
                warnings=preview["warnings"], variables=[v.describe(project) for v in variables(project)])


def prepare(body):
    check_size(body, MAX_DRAFT)
    project = materialize(body)
    if variation := body.get("variation"):
        validate_project(project, for_run=False)
        project = _derive(project, **variation)
    return _inspect(project)


def batch(body):
    fields(body, ["request", "variable", "values"])
    sweep = parse(Sweep, dict(variable=body["variable"], values=body["values"]))
    if len(set(sweep.values)) != len(sweep.values):
        raise WireError("/values", "分组值不能重复")
    project = materialize(body["request"])
    if body["request"].get("variation"):
        raise WireError("/request/variation", "批量请求不能叠加另一项变量")
    validate_project(project, for_run=False)
    groups = []
    for i, value in enumerate(sweep.values):
        try:
            row = _inspect(_derive(project, sweep.variable, value, i))
        except WireError as exc:
            raise WireError(exc.path, f"第 {i + 1} 组 · {exc.message}", exc.code, exc.nodeId) from None
        groups.append(dict(value=value, inputDigest=row["inputDigest"], warnings=row["warnings"]))
    return dict(groups=groups)
