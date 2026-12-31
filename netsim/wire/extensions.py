"""Versioned, device-independent protocols. Validation never imports project code."""
import json
import re
from typing import Annotated, Literal, NotRequired, TypedDict

from pydantic import Field, PositiveInt, ValidationError

from .common import MAX_SOURCE_BYTES, Id, Model, WireError, loads_json

Layer = Literal["application", "transport", "network", "link", "physical"]
LAYERS = ("physical", "link", "network", "transport", "application")
SERVICES = {"wire": -1, "ethernet": 1, "ipv4": 2, "udp": 3}
RESERVED = {*SERVICES, "bridge", "arp", "rip", "line", "dns", "ppp", "icmp"}
Label = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[^\x00-\x1f]+$")]
Number = Annotated[int, Field(ge=1, le=65535)]
VlanId = Annotated[int, Field(ge=1, le=4094)]
Value = Annotated[int, Field(ge=-2147483648, le=4294967295)] | Annotated[str, Field(max_length=1024)]
Values = dict[Id, Value]
TYPES = {"u8": (0, 255), "u16": (0, 65535), "i16": (-32768, 32767),
         "u32": (0, 4294967295), "i32": (-2147483648, 2147483647)}
EXTENSION_CALLBACKS = (
    dict(callback="on_send", inputs=["fields", "payload", "meta"], optional=True),
    dict(callback="on_receive", inputs=["raw", "meta"], optional=True),
    dict(callback="on_timer", inputs=["key", "meta"], optional=True),
)
ACTION_FIELDS = {"down": ["raw"], "up": ["payload"], "wait": ["key", "delay"],
                 "cancel": ["key"], "observe": [], "drop": ["note"]}


class ExtensionField(Model):
    key: Id
    name: Label
    type: Literal["u8", "u16", "i16", "u32", "i32", "text"]
    initial: Value
    access: Literal["input", "output"] = "input"
    unit: str = Field(default="", max_length=18)
    scale: float = Field(default=1, gt=0, le=1_000_000)


class Reading(Model):
    key: Id
    name: Label
    type: Literal["number", "text"] = "number"
    unit: str = Field(default="", max_length=18)


class PortPreset(Model):
    port: Number
    name: Label
    nextPort: Number | None = None


class Interface(Model):
    """The first literal in a program describes its own public inputs and outputs."""
    fields: list[ExtensionField] = Field(default_factory=list, max_length=24)
    signals: list[Reading] = Field(default_factory=list, max_length=24)
    ports: list[PortPreset] = Field(default_factory=list, max_length=16)


def interface(source, path=None):
    # A double-quoted JSON-compatible Python dict. Read only its literal,
    # never import, evaluate or compile anything during edit or preflight.
    source = source.lstrip()
    while source.startswith("#"):
        source = source.partition("\n")[2].lstrip()
    start = re.match(r"INTERFACE[ \t]*=[ \t]*", source)
    if not start:
        return Interface()
    try:
        _, end = json.JSONDecoder().raw_decode(source, start.end())
        if source[end:].split("\n", 1)[0].strip().split("#", 1)[0].strip():
            raise ValueError
        value = loads_json(source[start.end():end])
        spec = Interface.model_validate(value)
        for group in (spec.fields, spec.signals):
            if len({f.key for f in group}) != len(group):
                raise ValueError
        ports = {p.port for p in spec.ports}
        if len(ports) != len(spec.ports) or any(p.nextPort is not None and (
                p.nextPort not in ports or p.nextPort == p.port) for p in spec.ports):
            raise ValueError
        if any(not fits(f.type, f.initial) for f in spec.fields):
            raise ValueError
        return spec
    except (ValueError, ValidationError, RecursionError):
        raise WireError(path, "请检查源码开头的 INTERFACE 声明、字段类型和初值") from None


Observations = dict[Id, int | float | Annotated[str, Field(max_length=1024)]]


Signal = Annotated[str, Field(pattern=r"^[A-Za-z][A-Za-z0-9_./-]{0,191}$")]


class ReadingInstrument(Model):
    signal: Signal
    overlay: Signal | None = None
    kind: Literal["line", "bars", "value"]


class EventInstrument(Model):
    signal: Literal["event"]
    kind: Literal["wave", "bits", "ranges", "sequence", "state"]


Instrument = Annotated[ReadingInstrument | EventInstrument, Field(discriminator="kind")]
METERS = {"value": "数值与文本", "line": "趋势图", "bars": "条形图", "wave": "数字波形",
          "bits": "位段图", "ranges": "字节区间图", "sequence": "交互时序图", "state": "状态表"}


class Revision(Model):
    id: Id
    name: Label
    revision: PositiveInt
    source: str = Field(pattern=r"^[^\r]*$", max_length=MAX_SOURCE_BYTES)


class Extension(Model):
    id: Id
    name: Label
    layer: Layer
    lower: Id
    openEvent: bool = False
    number: Number | None = None
    programs: list[Revision] = Field(min_length=1, max_length=16)
    send: Id
    receive: Id

    def fields_for(self, version=None):
        program = next(p for p in self.programs if p.id == (version or self.send))
        return interface(program.source).fields


class ExtensionTraffic(TypedDict):
    kind: Literal["extension"]
    protocol: Id
    values: Values
    srcPort: Number
    dstPort: Number
    body: NotRequired[Annotated[str, Field(pattern=r"^(?:[0-9a-fA-F]{2})*$", max_length=2920)]]
    fault: NotRequired[Literal["first_data", "first_ack"]]


class VlanPort(Model):
    mode: Literal["access", "trunk"]
    vlans: list[VlanId] = Field(min_length=1, max_length=64)


class VlanConfig(Model):
    protocol: Id
    ports: dict[Id, VlanPort]


Selections = dict[Id, dict[Literal["send", "receive"], Id | None]]


def fits(kind, value):
    if kind == "text":
        return type(value) is str and len(value.encode("utf-8")) <= 1024
    lo, hi = TYPES[kind]
    return type(value) is int and lo <= value <= hi


def check_definitions(items, reserved=()):
    index, taken = {}, set(reserved)
    for i, item in enumerate(items):
        path = f"/extensions/{i}"
        if item.id in index or item.id in RESERVED:
            raise WireError(path + "/id", "协议标识重复或与内置服务同名")
        index[item.id] = item
        own = set()
        for j, version in enumerate(item.programs):
            if version.id in taken:
                raise WireError(f"{path}/programs/{j}/id", "程序版本标识重复")
            if len(version.source.encode()) > MAX_SOURCE_BYTES:
                raise WireError(f"{path}/programs/{j}/source", "源码超过 64 KiB", "LIMIT")
            interface(version.source, f"{path}/programs/{j}/source")
            own.add(version.id)
            taken.add(version.id)
        for role in ("send", "receive"):
            if getattr(item, role) not in own:
                raise WireError(f"{path}/{role}", "请选择本协议的程序版本")
    for i, item in enumerate(items):
        path = f"/extensions/{i}/lower"
        lower = item.lower
        if lower == "bridge":
            if item.layer != "link":
                raise WireError(path, "交换机端口处理属于数据链路层")
        else:
            level = SERVICES.get(lower)
            if level is None:
                if lower not in index or index[lower].lower == "bridge":
                    raise WireError(path, "请先提供可用的下层协议")
                level = LAYERS.index(index[lower].layer)
            if LAYERS.index(item.layer) <= level:
                raise WireError(path, "下层服务必须低于当前协议")
        if lower == "ipv4":
            if item.number is None or item.number > 255 or item.number in (1, 17):
                raise WireError(path[:-5] + "number", "请选择 1 至 255 内未被 ICMP 或 UDP 使用的协议号")
        elif lower == "ethernet":
            if item.number is None or item.number < 1536 or item.number in (0x800, 0x806, 0x8100):
                raise WireError(path[:-5] + "number", "请选择可用的以太网类型，实验建议 0x88B5")
        elif item.number is not None:
            raise WireError(path[:-5] + "number", "仅 IPv4 和以太网需要协议号")
    return index


def stack(index, key):
    chain = []
    while key in index:
        chain.append(index[key])
        key = index[key].lower
    return chain


def check_extensions(project, reserved):
    index = check_definitions(project.extensions, reserved)
    for i, node in enumerate(project.nodes):
        path = f"/nodes/{i}"
        for key, roles in node.extensionRoles.items():
            item = index.get(key)
            if item is None or node.type != ("switch" if item.lower == "bridge" else "host"):
                raise WireError(path + "/extensionRoles", "设备不支持这个扩展角色", nodeId=node.id)
            for role, version in roles.items():
                if version is not None and version not in {p.id for p in item.programs}:
                    raise WireError(f"{path}/extensionRoles/{key}/{role}", "请选择该协议的程序版本")
        if node.vlan is not None:
            config = node.vlan
            if (node.type != "switch" or config.protocol not in index
                    or index[config.protocol].lower != "bridge"):
                raise WireError(path + "/vlan", "交换机需要链路层端口协议")
            if config.ports.keys() != {p.id for p in node.ports}:
                raise WireError(path + "/vlan/ports", "请为每个交换机端口配置 VLAN")
            for port, setup in config.ports.items():
                if (setup.mode == "access" and len(setup.vlans) != 1
                        or len(setup.vlans) != len(set(setup.vlans))):
                    raise WireError(f"{path}/vlan/ports/{port}", "接入口只能指定一个 VLAN，中继列表不能重复")
    for layer, meter in project.instruments.items():
        path = f"/instruments/{layer}"
        if isinstance(meter, ReadingInstrument):
            if meter.signal == "event" or meter.overlay in ("event", meter.signal):
                raise WireError(path, "请选择不同的实际测量项")
        elif meter.kind == "wave" and layer != "physical" or meter.kind == "ranges" and layer != "network":
            raise WireError(path, "波形需要物理层样值，字节区间图需要网络层分片")
    for i, flow in enumerate(project.flows):
        path = f"/flows/{i}"
        traffic = flow.traffic
        custom = bool(traffic and traffic["kind"] == "extension")
        if flow.ipBytes is not None and flow.ipBytes < 32:
            traffic = flow.traffic or {}
            if not (project.lab and (traffic.get("kind") == "ipv4" or
                    traffic.get("kind") == "udp" and traffic.get("payload") and flow.ipBytes >= 29)):
                raise WireError(path + "/ipBytes", "此业务需要至少 32 B，短载荷请在分层实验直接指定")
        if custom != (flow.ipBytes is None):
            raise WireError(path + "/ipBytes", "自定义业务按实际报文计算长度，其他业务需要 IP 总长")
        if not custom:
            continue
        chain = stack(index, traffic["protocol"])
        if not chain or chain[-1].lower == "bridge":
            raise WireError(path + "/traffic/protocol", "请选择可发起的协议")
        node = next((n for n in project.nodes if n.id == flow.source), None)
        version = node.extensionRoles.get(chain[0].id, {}).get("send") if node else None
        fields = {f.key: f.type for f in chain[0].fields_for(version)}
        for key, value in traffic["values"].items():
            if key not in fields or not fits(fields[key], value):
                raise WireError(path + "/traffic/values/" + key, "发送字段未知或超出类型范围")
        if "fault" in traffic and (chain[-1].lower != "ipv4" or chain[-1].number != 6):
            raise WireError(path + "/traffic/fault", "数据段和确认丢失只适用于 TCP 实验")


def tcp_fault(fault, source, target, node, frame):
    """Select an actual first-hop TCP frame, before a possible trunk tag."""
    if (len(frame) < 58 or frame[12:15] != b"\x08\x00\x45" or frame[23] != 6
            or int.from_bytes(frame[20:22]) & 0x1fff):
        return False
    return tcp_segment_fault(fault, source, target, node, frame[34:14 + int.from_bytes(frame[16:18])])


def tcp_service_fault(fault, source, target, node, service, raw):
    if service == "network":
        if len(raw) < 40 or raw[0] != 0x45 or raw[9] != 6 or int.from_bytes(raw[6:8]) & 0x1fff:
            return False
        raw = raw[20:int.from_bytes(raw[2:4])]
    elif service != "datagram":
        return False
    return tcp_segment_fault(fault, source, target, node, raw)


def tcp_segment_fault(fault, source, target, node, segment):
    """Same one-shot selector for a real wire frame and an ideal IP service."""
    if len(segment) < 20:
        return False
    width = (segment[12] >> 4) * 4
    size = len(segment) - width
    flags = segment[13]
    if width < 20:
        return False
    if fault == "first_data":
        return node == source and size > 0 and flags & 0x07 == 0
    return fault == "first_ack" and node == target and size == 0 and flags == 0x10
