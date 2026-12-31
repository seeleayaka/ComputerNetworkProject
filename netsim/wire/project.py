"""Editable project structure and the additional checks required at run.start."""

from typing import Annotated, Literal, NotRequired, TypedDict

from pydantic import Field, FiniteFloat, NonNegativeInt, PositiveInt, ValidationError

from netsim.api.protocols import DNS_PATTERN

from .common import (
    LIMITS, MAX_SOURCE_BYTES, Id, IPv4, Mac, Model, Text, Version, WireError,
    check_size, model_error,
)
from .lab import LabPlan, When, check_lab
from .library import DEVICE_ROLES, DeviceRoles, ProtocolLibrary, check_library
from .runtime import Runtime, check_runtime, explicit, rip_enabled
from .extensions import Extension, ExtensionTraffic, Instrument, Layer, Selections, VlanConfig, check_extensions, interface

Medium = Literal["ethernet", "ppp"]
Slot = Literal["bridge", "rip"]
Mtu = Annotated[int, Field(ge=68, le=1500)]
IpBytes = Annotated[int, Field(ge=21, le=1500)]
Ttl = Annotated[int, Field(ge=1, le=255)]


class PortConfig(Model):
    medium: Medium
    mtu: Mtu
    mac: Mac | None
    ip: IPv4 | None
    bits: Annotated[int, Field(ge=0, le=32)] | None
    gateway: IPv4 | None


class Port(PortConfig):
    id: Id


class Node(Model):
    id: Id
    type: Literal["host", "switch", "router"]
    x: FiniteFloat
    y: FiniteFloat
    ports: list[Port]
    bindings: dict[Slot, Id] = Field(default_factory=dict)
    protocolRoles: DeviceRoles = Field(default_factory=dict)
    extensionRoles: Selections = Field(default_factory=dict)
    vlan: VlanConfig | None = None


class Endpoint(Model):
    nodeId: Id
    portId: Id


class Link(Model):
    id: Id
    a: Endpoint
    b: Endpoint
    rateKbps: int = Field(ge=1, le=100_000)
    delayMs: int = Field(ge=0, le=1000)
    up: bool


class Program(Model):
    id: Id
    slot: Slot
    name: Text
    revision: PositiveInt
    source: str = Field(pattern=r"^[^\r]*$", max_length=MAX_SOURCE_BYTES)


PortNumber = Annotated[int, Field(ge=1, le=65_535)]


class IPv4Traffic(TypedDict):
    kind: Literal["ipv4"]
    protocol: Literal[253, 254]
    payload: NotRequired[Annotated[str, Field(pattern=r"^(?:[0-9A-Fa-f]{2})+$", max_length=2960)]]


class UdpTraffic(TypedDict):
    kind: Literal["udp"]
    srcPort: PortNumber
    dstPort: PortNumber
    payload: NotRequired[Annotated[str, Field(pattern=r"^(?:[0-9A-Fa-f]{2})+$", max_length=2944)]]


class EchoTraffic(TypedDict):
    kind: Literal["echo"]
    reply: bool


DnsName = Annotated[str, Field(max_length=63, pattern=DNS_PATTERN)]


class DnsTraffic(TypedDict):
    kind: Literal["dns"]
    name: DnsName
    answerIp: IPv4 | None


Traffic = Annotated[IPv4Traffic | UdpTraffic | EchoTraffic | DnsTraffic | ExtensionTraffic, Field(discriminator="kind")]


class Flow(Model):
    id: Id
    source: Id
    target: Id
    sourcePortId: Id | None = None
    targetPortId: Id | None = None
    dstMac: Mac | None = None
    startMs: NonNegativeInt
    intervalMs: PositiveInt
    count: PositiveInt
    ipBytes: IpBytes | None
    ttl: Ttl
    df: bool
    traffic: Traffic | None = None
    when: When | None = None


class Action(Model):
    when: When | None = None
    tMs: int = Field(ge=-10_000, le=90_000)
    linkId: Id
    up: bool


class DropOnce(Endpoint):
    flowId: Id
    ordinal: PositiveInt
    fragmentIndex: PositiveInt


class Settings(TypedDict):
    periodMs: Annotated[int, Field(ge=1000, le=4000)]
    coldArp: bool
    warmupMs: Annotated[int, Field(ge=0, le=10_000)]
    dropOnce: NotRequired[DropOnce]
    captureInputs: NotRequired[bool]
    captureBuiltins: NotRequired[bool]


class Objective(Model):
    """The author's research focus. It never selects the simulated stack or tasks."""
    layer: Layer
    question: str = Field(default="", max_length=120, pattern=r"^[^\x00-\x1f\x7f]*$")


class SceneDevice(Model):
    bindings: dict[Slot, Id] = Field(default_factory=dict)
    protocolRoles: DeviceRoles = Field(default_factory=dict)
    extensionRoles: Selections = Field(default_factory=dict)
    vlan: VlanConfig | None = None


class Scene(Model):
    """A named overlay. Ports, cables, positions and version sources live only once."""
    name: str = Field(min_length=1, max_length=64)
    settings: Settings
    lab: LabPlan | None = None
    objective: Objective | None = None
    flows: list[Flow]
    actions: list[Action]
    devices: dict[Id, SceneDevice]
    roles: dict[str, dict[str, Id | None]] = Field(default_factory=dict)
    versions: dict[Id, dict[Literal["send", "receive"], Id]] = Field(default_factory=dict)


class Project(Model):
    format: Literal["python-lab"]
    version: Version
    nodes: list[Node] = Field(max_length=LIMITS["maxNodes"])
    links: list[Link] = Field(max_length=LIMITS["maxLinks"])
    programs: list[Program] = Field(default_factory=list)
    protocols: ProtocolLibrary | None = None
    extensions: list[Extension] = Field(default_factory=list, max_length=32)
    instruments: dict[Layer, Instrument] = Field(default_factory=dict)
    flows: list[Flow]
    actions: list[Action]
    settings: Settings
    runtime: Runtime | None = None
    lab: LabPlan | None = None
    objective: Objective | None = None
    scenes: list[Scene] = Field(default_factory=list, max_length=24)


def _index(items, path):
    index = {}
    for i, item in enumerate(items):
        if item.id in index:
            raise WireError(f"{path}/{i}/id", "标识符重复")
        index[item.id] = item
    return index


def _check_selections(node, path, versions):
    capabilities = DEVICE_ROLES[node.type]
    for protocol, choices in node.protocolRoles.items():
        base = f"{path}/protocolRoles/{protocol}"
        if protocol not in capabilities and not choices:
            raise WireError(base, "本设备不支持该协议", nodeId=node.id)
        for role, version in choices.items():
            if role not in capabilities.get(protocol, ()):
                raise WireError(f"{base}/{role}", "本设备不支持该协议角色", nodeId=node.id)
            if version is not None and versions.get(version) != protocol:
                raise WireError(f"{base}/{role}", "本机所选程序不存在或协议不匹配", nodeId=node.id)


def _check_node(node: Node, path, programs, macs, ips, roles, project):
    lab = project.lab
    device = (project.runtime or {}).get("devices", {}).get(node.id, {})
    slot = {"switch": "bridge", "router": "rip"}.get(node.type)
    role = {"bridge": "forward", "rip": "receive"}.get(slot)
    required = slot and (not lab or slot in lab.enabled)
    if slot == "rip":
        rip = device.get("rip", {})
        if not rip_enabled(project.runtime, node.id) or explicit(project) and not any(
                p.medium == "ppp" and p.ip is not None and p.bits is not None
                and rip.get("interfaces", {}).get(p.id) != "off" for p in node.ports):
            required = False
    if (required and slot not in node.bindings and role not in roles.get(slot, {})
            and role not in node.protocolRoles.get(slot, {})):
        raise WireError(f"{path}/bindings/{slot}", "请先绑定程序", nodeId=node.id)
    for name, ref in node.bindings.items():
        if name != slot or ref not in programs or programs[ref].slot != slot:
            raise WireError(f"{path}/bindings/{name}", "程序不存在或槽不兼容", nodeId=node.id)
    if node.type == "host" and len(node.ports) != 1:
        raise WireError(f"{path}/ports", "主机需要一个端口", nodeId=node.id)
    for j, port in enumerate(node.ports):
        base = f"{path}/ports/{j}"
        if port.medium == "ppp" and node.type != "router":
            raise WireError(f"{base}/medium", "PPP 仅用于路由器", nodeId=node.id)
        if node.type != "host" and port.gateway is not None:
            raise WireError(f"{base}/gateway", "仅主机可设置默认网关", nodeId=node.id)
        if node.type == "switch" and (port.ip is not None or port.bits is not None):
            raise WireError(base, "交换机端口不配置 IP 或前缀长度", nodeId=node.id)
        if port.mac is not None:
            mac = port.mac.lower()
            if port.medium != "ethernet" or int(mac[:2], 16) & 1 or mac in macs:
                raise WireError(f"{base}/mac", "仅以太网可设置唯一的单播 MAC", nodeId=node.id)
            macs.add(mac)
        if port.ip is not None:
            if port.ip in ips:
                raise WireError(f"{base}/ip", "IP 地址重复", nodeId=node.id)
            ips.add(port.ip)


def check_project(project: Project, *, for_run: bool):
    nodes = _index(project.nodes, "/nodes")
    links = _index(project.links, "/links")
    programs = _index(project.programs, "/programs")
    roles = {}
    if project.protocols is not None:
        check_library(project.protocols, prefix="/protocols", reserved=programs)
        roles = project.protocols.roles
    versions = {p.id: p.protocol for p in project.protocols.programs} if project.protocols else {}
    check_extensions(project, programs.keys() | versions.keys())
    for i, node in enumerate(project.nodes):
        _check_selections(node, f"/nodes/{i}", versions)
    if project.settings.get("captureBuiltins") and not project.settings.get("captureInputs"):
        raise WireError("/settings/captureBuiltins", "记录内置处理需要同时记录协议输入")
    flows = _index(project.flows, "/flows")
    ports = {n.id: _index(n.ports, f"/nodes/{i}/ports") for i, n in enumerate(project.nodes)}
    for i, program in enumerate(project.programs):
        if len(program.source.encode()) > MAX_SOURCE_BYTES:
            raise WireError(f"/programs/{i}/source", "源码超过 64 KiB", "LIMIT")
        interface(program.source, f"/programs/{i}/source")
    if sum(f.count for f in project.flows) > LIMITS["maxPackets"]:
        raise WireError("/flows", "业务原报总数超过 60", "LIMIT")
    if not for_run:
        return
    if not nodes:
        raise WireError("/nodes", "请先添加设备")
    check_lab(project, nodes, links, ports)
    check_runtime(project, nodes, ports)
    macs, ips = set(), set()
    for i, node in enumerate(project.nodes):
        _check_node(node, f"/nodes/{i}", programs, macs, ips, roles, project)

    def port_at(end, path):
        if end.nodeId not in nodes:
            raise WireError(f"{path}/nodeId", "设备不存在")
        if end.portId not in ports[end.nodeId]:
            raise WireError(f"{path}/portId", "端口不存在", nodeId=end.nodeId)
        return ports[end.nodeId][end.portId]

    occupied, pairs = set(), set()
    for i, link in enumerate(project.links):
        path = f"/links/{i}"
        a, b = port_at(link.a, f"{path}/a"), port_at(link.b, f"{path}/b")
        pair = frozenset((link.a.nodeId, link.b.nodeId))
        if len(pair) < 2 or pair in pairs and not explicit(project):
            raise WireError(path, "禁止自环或并行链路")
        pairs.add(pair)
        if a.medium != b.medium:
            raise WireError(path, "链路两端介质不兼容")
        for name, end in (("a", link.a), ("b", link.b)):
            key = (end.nodeId, end.portId)
            if key in occupied:
                raise WireError(f"{path}/{name}/portId", "端口已被占用", nodeId=end.nodeId)
            occupied.add(key)

    for i, flow in enumerate(project.flows):
        traffic = flow.traffic
        if traffic and traffic["kind"] == "ipv4":
            if not project.lab:
                raise WireError(f"/flows/{i}/traffic", "直接输入数据报需要指定实验目标")
            if "payload" in traffic and len(traffic["payload"]) != (flow.ipBytes - 20) * 2:
                raise WireError(f"/flows/{i}/traffic/payload", "IPv4 载荷长度应为 IP 总长减去 20 B")
        if traffic and traffic["kind"] == "dns" and flow.ipBytes != 46 + len(traffic["name"]):
            raise WireError(f"/flows/{i}/ipBytes", "DNS 查询的 IP 总长应为 46 B 加上域名字符数")
        if traffic and traffic["kind"] == "udp" and "payload" in traffic:
            if len(traffic["payload"]) != (flow.ipBytes - 28) * 2:
                raise WireError(f"/flows/{i}/traffic/payload", "UDP 载荷字节数应为 IP 总长减去 28 B")
        ordinary = not traffic or traffic["kind"] in ("udp", "ipv4")
        for name, ref in (("source", flow.source), ("target", flow.target)):
            path = f"/flows/{i}/{name}"
            if ref not in nodes or nodes[ref].type != "host" and not (
                    explicit(project) and ordinary and nodes[ref].type == "router"):
                raise WireError(path, "流量端点必须是已有主机，显式网络也支持路由器的 IPv4 或 UDP")
            pid = getattr(flow, name + "PortId")
            if pid is not None and (not explicit(project) or pid not in ports[ref]):
                raise WireError(path + "PortId", "显式网络需指定实际存在的端口", nodeId=ref)
            if pid is None and len(ports[ref]) != 1:
                raise WireError(path + "PortId", "请选择具体的接口", nodeId=ref)
        if flow.dstMac is not None:
            source = ports[flow.source]
            if (not explicit(project) or not ordinary or not {"ethernet", "ipv4"} <= set(project.lab.enabled)
                    or source[flow.sourcePortId or next(iter(source))].medium != "ethernet"):
                raise WireError(f"/flows/{i}/dstMac", "手动外层 MAC 需要显式以太网与 IPv4 或 UDP 操作")
        if flow.source == flow.target:
            raise WireError(f"/flows/{i}/target", "流量两端必须不同")
        if flow.startMs + (flow.count - 1) * flow.intervalMs > 90_000:
            raise WireError(f"/flows/{i}", "末次发包不得晚于 90000 ms", "LIMIT")

    settings = project.settings
    if not settings["coldArp"] and settings["warmupMs"] < 1650:
        raise WireError("/settings/warmupMs", "ARP 预热需要至少 1650 ms")
    for i, action in enumerate(project.actions):
        if action.linkId not in links:
            raise WireError(f"/actions/{i}/linkId", "链路不存在")
        if action.tMs < 0 and (not action.up or action.tMs < -settings["warmupMs"]):
            raise WireError(f"/actions/{i}", "负时间只允许在预热窗内接通链路")
    if drop := settings.get("dropOnce"):
        port_at(drop, "/settings/dropOnce")
        if drop.flowId not in flows:
            raise WireError("/settings/dropOnce/flowId", "流量不存在")
        if drop.ordinal > flows[drop.flowId].count:
            raise WireError("/settings/dropOnce/ordinal", "原报序号超出范围")


def check_version(data):
    if isinstance(data, dict):
        if data.get("format") != "python-lab":
            raise WireError("/format", "工程格式不兼容", "VERSION")
        if type(data.get("version")) is not int or data["version"] != 1:
            raise WireError("/version", "工程版本不兼容", "VERSION")


def validate_project(data: dict, *, for_run: bool = True) -> Project:
    check_size(data, LIMITS["maxInputBytes"])
    check_version(data)
    try:
        project = Project.model_validate(data)
    except ValidationError as exc:
        raise model_error(exc) from None
    check_project(project, for_run=for_run)
    return project
