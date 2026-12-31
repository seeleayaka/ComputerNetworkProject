"""Opt-in network configuration. Absent runtime keeps the v1 addressing policy."""
from typing import Annotated, Literal, TypedDict

from pydantic import Field

from .common import Id, IPv4, Model, WireError
from .lab import CatalogId, Time, When, _condition, participants


PARAMETERS = [
    dict(key="rip.enabled", name="RIP 进程", type="boolean", group="basic", devices=["router"],
         default=True, inherit="runtime.ripDefaultEnabled", unit=""),
    dict(key="rip.interfaces", name="参与方式", type="map", group="basic", devices=["router"], medium="ppp",
         values=["active", "passive", "off"], default="active", unit=""),
    dict(key="rip.periodMs", name="通告周期", type="integer", group="advanced", devices=["router"],
         min=1000, max=4000, default=2000, inherit="settings.periodMs", unit="ms"),
    dict(key="rip.triggeredUpdates", name="触发更新", type="boolean", group="advanced", devices=["router"], default=True, unit=""),
    dict(key="rip.reverseMode", name="反向通告", type="enum", group="advanced", devices=["router"], builtinRole="send",
         values=["poison", "omit", "off"], default="poison", unit=""),
    dict(key="rip.timeoutMs", name="路由失效等待", type="integer", group="advanced", devices=["router"],
         min=1000, max=60_000, default=12_000, unit="ms"),
    dict(key="rip.garbageMs", name="失效路由回收", type="integer", group="advanced", devices=["router"],
         min=1000, max=60_000, default=8000, unit="ms"),
    dict(key="arp.timeoutMs", name="ARP 应答等待", type="integer", group="advanced", devices=["host", "router"],
         min=1, max=10_000, default=1500, unit="ms"),
    dict(key="arp.ageMs", name="ARP 缓存寿命", type="integer", group="advanced", devices=["host", "router"],
         min=1, max=120_000, default=60_000, unit="ms"),
    dict(key="arp.retries", name="ARP 重试次数", type="integer", group="advanced", devices=["host", "router"],
         min=0, max=5, default=0, unit="次"),
]


class Timed(Model):
    tMs: Time
    nodeId: Id
    when: When | None = None


class ArpClear(Timed):
    kind: Literal["arpClear"]
    portId: Id
    targetIp: IPv4 | None = None


class PortSwitch(Timed):
    kind: Literal["port"]
    portId: Id
    up: bool


class DirectionSwitch(Timed):
    kind: Literal["direction"]
    portId: Id
    linkId: Id
    up: bool


class ProtocolSwitch(Timed):
    kind: Literal["protocol"]
    protocol: CatalogId
    enabled: bool


Control = Annotated[ArpClear | PortSwitch | DirectionSwitch | ProtocolSwitch, Field(discriminator="kind")]


class Routing(TypedDict, total=False):
    enabled: bool
    periodMs: Annotated[int, Field(ge=1000, le=4000)]
    interfaces: dict[Id, Literal["active", "passive", "off"]]
    triggeredUpdates: bool
    reverseMode: Literal["poison", "omit", "off"]
    timeoutMs: Annotated[int, Field(ge=1000, le=60_000)]
    garbageMs: Annotated[int, Field(ge=1000, le=60_000)]


class Resolution(TypedDict, total=False):
    timeoutMs: Annotated[int, Field(ge=1, le=10_000)]
    ageMs: Annotated[int, Field(ge=1, le=120_000)]
    retries: Annotated[int, Field(ge=0, le=5)]


class DeviceOptions(TypedDict, total=False):
    rip: Routing
    arp: Resolution


class Runtime(TypedDict, total=False):
    addressing: Literal["explicit", "legacy"]
    ripDefaultEnabled: bool
    devices: dict[Id, DeviceOptions]
    controls: Annotated[list[Control], Field(max_length=512)]


def options(project, node):
    return (project.get("runtime") or {}).get("devices", {}).get(node, {})


def rip_enabled(runtime, node):
    """A device choice overrides the default for this particular experiment."""
    runtime = runtime or {}
    rip = runtime.get("devices", {}).get(node, {}).get("rip", {})
    return rip.get("enabled", runtime.get("ripDefaultEnabled", True))


def parameter_default(project, spec):
    if "inherit" not in spec:
        return spec["default"]
    section, key = spec["inherit"].split(".")
    return (project.get(section) or {}).get(key, spec["default"])


def configurations(project):
    """Resolve inherited settings without writing defaults into the network."""
    profiles = {}
    roles = (project.get("protocols") or {}).get("roles", {})
    for node in project["nodes"]:
        rows = []
        settings = options(project, node["id"])
        for spec in PARAMETERS:
            if node["type"] not in spec["devices"]:
                continue
            protocol, field = spec["key"].split(".")
            role = spec.get("builtinRole")
            local = node.get("protocolRoles", {}).get(protocol, {})
            if role and (role in local or role in roles.get(protocol, {})):
                continue
            configured = settings.get(protocol, {})
            default = parameter_default(project, spec)
            ports = [p["id"] for p in node["ports"] if p["medium"] == spec.get("medium")] if spec.get("medium") else [None]
            for pid in ports:
                target, key = (configured.get(field, {}), pid) if pid else (configured, field)
                value = target.get(key, default)
                rows.append(dict(key=spec["key"], group=spec["group"], portId=pid, default=default, value=value,
                                 changed=value != default, inherited=key not in target))
        if rows:
            profiles[node["id"]] = dict(fields=rows, changed=sum(row["changed"] for row in rows),
                                        advancedChanged=sum(row["changed"] for row in rows if row["group"] == "advanced"))
    return profiles


def explicit(project):
    return project.runtime is not None and project.runtime.get("addressing", "explicit") == "explicit"


def check_runtime(project, nodes, ports):
    if project.runtime is None:
        return
    for key, device in project.runtime.get("devices", {}).items():
        path = f"/runtime/devices/{key}"
        if key not in nodes:
            raise WireError(path, "配置引用的设备不存在", nodeId=key)
        if "arp" in device and nodes[key].type == "switch":
            raise WireError(path + "/arp", "二层交换机没有 ARP 服务", nodeId=key)
        if "rip" not in device:
            continue
        if nodes[key].type != "router":
            raise WireError(path + "/rip", "RIP 需要路由器", nodeId=key)
        if "reverseMode" in device["rip"]:
            local = nodes[key].protocolRoles.get("rip", {})
            inherited = project.protocols.roles.get("rip", {}) if project.protocols else {}
            if "send" in local or "send" in inherited:
                raise WireError(path + "/rip/reverseMode", "反向通告策略仅适用于内置 RIP 发送实现", nodeId=key)
        for pid in device["rip"].get("interfaces", {}):
            if pid not in ports[key] or ports[key][pid].medium != "ppp":
                raise WireError(f"{path}/rip/interfaces/{pid}", "RIP 收发需要已有 PPP 接口", nodeId=key)
    _check_controls(project, nodes, ports)
    if not explicit(project):
        return
    if not project.settings["coldArp"]:
        raise WireError("/settings/coldArp", "显式网络以空缓存开始，请用真实 ARP 或业务输入预热")
    if not project.lab:
        raise WireError("/lab", "显式网络运行前请选择参与协议和截止时间")
    slots = {}
    for i, action in enumerate(project.actions):
        if action.when:
            continue
        key = action.linkId, action.tMs
        if slots.setdefault(key, action.up) != action.up:
            raise WireError(f"/actions/{i}/up", "同一时刻不能对同一链路安排相反动作")


def _check_controls(project, nodes, ports):
    from .library import DEVICE_ROLES

    controls = project.runtime.get("controls", [])
    if not controls:
        return
    if not project.lab:
        raise WireError("/runtime/controls", "动态操作需要指定实验协议与截止时间")
    enabled = participants(project.lab.enabled)
    links = {link.id: link for link in project.links}
    cables = {(end.nodeId, end.portId): link.id for link in project.links for end in (link.a, link.b)}
    extensions = {item.id: item for item in project.extensions}
    flow_ids = {flow.id for flow in project.flows}
    slots = {}
    for i, cmd in enumerate(controls):
        path = f"/runtime/controls/{i}"
        key = cmd.nodeId
        if key not in nodes:
            raise WireError(path + "/nodeId", "操作目标设备不存在", nodeId=key)
        if cmd.tMs > project.lab.endMs:
            raise WireError(path + "/tMs", "操作超过实验截止时间", nodeId=key)
        if rule := cmd.when:
            _condition(rule, path + "/when", ports, links)
            if rule["event"] == "reply":
                if rule.get("flowId") not in flow_ids or rule.keys() - {"event", "nth", "flowId"}:
                    raise WireError(path + "/when", "请指定接收响应的业务")
            elif "flowId" in rule:
                raise WireError(path + "/when/flowId", "业务条件仅适用于收到响应")
        if cmd.kind == "protocol":
            protocol = cmd.protocol
            ext = extensions.get(protocol)
            supported = protocol in DEVICE_ROLES[nodes[key].type]
            if protocol == "rip" and not rip_enabled(project.runtime, key):
                supported = False
            if ext:
                supported = bool(nodes[key].vlan) if ext.lower == "bridge" else nodes[key].type == "host"
            if protocol not in enabled or not supported:
                raise WireError(path + "/protocol", "请选择本次选配且设备支持的协议", nodeId=key)
            slot, value = (cmd.kind, key, protocol, cmd.tMs), cmd.enabled
        else:
            pid = cmd.portId
            if pid not in ports[key]:
                raise WireError(path + "/portId", "目标端口不存在", nodeId=key)
            if cmd.kind == "arpClear":
                if ("arp" not in enabled or nodes[key].type == "switch" or ports[key][pid].medium != "ethernet"):
                    raise WireError(path, "清表需要已选配 ARP 的主机或路由器以太网口", nodeId=key)
                continue
            cable = cables.get((key, pid))
            if not cable or cmd.kind == "direction" and cmd.linkId != cable:
                raise WireError(path, "请核对目标端口与接线", nodeId=key)
            slot, value = (cmd.kind, key, pid, cmd.tMs), cmd.up
        if not cmd.when and slots.setdefault(slot, value) != value:
            raise WireError(path, "同一时刻不能对同一对象安排相反操作", nodeId=key)
