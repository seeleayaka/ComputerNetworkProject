"""Initial state, allowed replacements, and the payload for every v1 event."""

from functools import lru_cache
from typing import Annotated, Literal, get_args

from pydantic import AfterValidator, Field, JsonValue, NonNegativeInt, PositiveInt, model_validator

from netsim.api.protocols import callbacks

from .common import ID_PATTERN, LIMITS, Id, IPv4, Mac, Model, Prefix, Text
from .lab import Body, CatalogId
from .runtime import Control
from .library import ProtocolName
from .extensions import Layer, Values, Label, Number, Observations, VlanPort
from .project import DnsName, Endpoint, IpBytes, Medium, Mtu, PortConfig, Traffic, Ttl

Byte = Annotated[int, Field(ge=0, le=255)]
Word = Annotated[int, Field(ge=0, le=65535)]
Hex = Annotated[str, Field(pattern=r"^(?:[0-9a-fA-F]{2})+$")]
Metric = Annotated[int, Field(ge=1, le=16)]


def _range(pair):
    if pair[0] >= pair[1]:
        raise ValueError("字节区间必须从小到大")
    return pair


ByteRange = Annotated[
    list[NonNegativeInt], Field(min_length=2, max_length=2), AfterValidator(_range),
]


class FdbRow(Model):
    mac: Mac
    portId: Id
    learnedMs: int
    vlan: int | None = Field(default=None, ge=1, le=4094)


class ArpRow(Model):
    ip: IPv4
    mac: Mac
    portId: Id
    expiresMs: int


class RouteRow(Model):
    prefix: Prefix
    metric: Metric
    via: IPv4 | None
    portId: Id
    direct: bool
    updatedMs: int


class ReassemblyRow(Model):
    src: IPv4
    dst: IPv4
    protocol: Byte
    ident: Word
    ranges: list[ByteRange]
    expiresMs: int


class PortState(PortConfig):
    up: bool


class NodeState(Model):
    ports: dict[Id, PortState]
    fdb: list[FdbRow]
    arp: list[ArpRow]
    routes: list[RouteRow]
    reassembly: list[ReassemblyRow]


class LinkState(Model):
    up: bool
    epoch: NonNegativeInt


class Initial(Model):
    nodes: dict[Id, NodeState] = Field(min_length=1, max_length=LIMITS["maxNodes"])
    links: dict[Id, LinkState] = Field(max_length=LIMITS["maxLinks"])


class FdbPatch(Model):
    path: str = Field(pattern=f"^/nodes/{ID_PATTERN}/fdb$")
    value: list[FdbRow]


class ArpPatch(Model):
    path: str = Field(pattern=f"^/nodes/{ID_PATTERN}/arp$")
    value: list[ArpRow]


class RoutePatch(Model):
    path: str = Field(pattern=f"^/nodes/{ID_PATTERN}/routes$")
    value: list[RouteRow]


class ReassemblyPatch(Model):
    path: str = Field(pattern=f"^/nodes/{ID_PATTERN}/reassembly$")
    value: list[ReassemblyRow]


class UpPatch(Model):
    path: str = Field(pattern=f"^/(?:links/{ID_PATTERN}|nodes/{ID_PATTERN}/ports/{ID_PATTERN})/up$")
    value: bool


class EpochPatch(Model):
    path: str = Field(pattern=f"^/links/{ID_PATTERN}/epoch$")
    value: NonNegativeInt


Patch = FdbPatch | ArpPatch | RoutePatch | ReassemblyPatch | UpPatch | EpochPatch


class Data(Model):
    patch: list[Patch] = Field(default_factory=list)


class Handoff(Data):
    service: Literal["neighbor", "network", "datagram", "message", "stream"]
    phase: Literal["resolve", "send", "receive", "drop"]
    opened: bool = False
    peer: Endpoint | None
    raw: Hex | None = None
    targetIp: IPv4 | None = None
    mac: Mac | None = None
    reason: Text | None = None


class LabInput(Data):
    inputId: Id
    ordinal: PositiveInt
    body: Body


class LabOutput(Data):
    inputId: Id
    ordinal: PositiveInt
    payload: Hex
    medium: Literal["bits", "ethernet", "ppp"]
    etherType: Word | None = None
    src: Mac | None = None
    dst: Mac | None = None


class Trigger(Data):
    group: Literal["inputs", "flows", "actions", "controls"]
    index: NonNegativeInt
    dueMs: NonNegativeInt


class ControlEvent(Data):
    index: NonNegativeInt
    command: Control


class LinkChange(Data):
    linkId: Id
    up: bool
    epoch: NonNegativeInt


class Send(Data):
    flowId: Id
    ordinal: PositiveInt
    packetId: PositiveInt
    src: IPv4
    dst: IPv4
    dstMac: Mac | None = None
    ipBytes: IpBytes | None
    ttl: Ttl
    df: bool
    traffic: Traffic | None = None


class Blocked(Data):
    flowId: Id
    ordinal: PositiveInt
    reason: Literal["missing_ipv4"]


class Subnet(Data):
    ip: IPv4
    mask: IPv4
    localNet: IPv4
    targetNet: IPv4
    nextHop: IPv4 | None


class Frame(Data):
    frameId: Text
    linkId: Id
    epoch: NonNegativeInt
    from_: Endpoint = Field(alias="from")
    to: Endpoint
    medium: Medium
    frameBytes: PositiveInt


class Transmission(Frame):
    queuedMs: NonNegativeInt
    txMs: PositiveInt
    delayMs: int = Field(ge=0, le=1000)
    arrivalMs: NonNegativeInt
    frameHex: Hex
    preheatLevels: Hex | None = None


class WireDrop(Frame):
    reason: Text


class ProtocolOff(Data):
    protocol: CatalogId
    controlSeq: PositiveInt | None = None
    role: Literal["initiator", "responder", "send", "forward", "receive"]

    @model_validator(mode="after")
    def check_stop(self):
        if self.protocol in get_args(ProtocolName):
            callbacks(self.protocol, self.role)
        elif not self.controlSeq or self.role not in ("send", "receive"):
            raise ValueError("动态停用的扩展需要明确角色和操作来源")
        if self.patch:
            raise ValueError("关闭协议不能更新设备状态")
        return self


@lru_cache(maxsize=64)
def _decision_fields(protocol, role, callback):
    # Keep only immutable release metadata. Never cache inputs or user outputs.
    spec = next((s for s in callbacks(protocol, role) if s["callback"] == callback), None)
    if spec is None:
        return (), None
    return tuple(spec.get("actions", ())), frozenset(spec["outputs"]) - {"action", "reason"}


class ProtocolDecision(Data):
    observations: Observations | None = None
    inputs: dict[Id, JsonValue] | None = None
    builtin: bool = False
    protocol: ProtocolName
    role: Literal["initiator", "responder", "send", "forward", "receive"]
    callback: Id
    programId: Id | None
    action: Text
    reason: Text
    outputs: dict[str, str | int | bool | None | list[str] | list[dict[str, str | int]]]

    @model_validator(mode="after")
    def check_hook(self):
        allowed, outputs = _decision_fields(self.protocol, self.role, self.callback)
        if (self.action not in allowed or self.outputs.keys() != outputs
                or not self.reason.strip() or self.patch):
            raise ValueError("协议角色、回调或动作不匹配")
        if self.builtin:
            if (self.programId is not None or not self.inputs
                    or (self.protocol, self.role) in (("bridge", "forward"), ("rip", "receive"))):
                raise ValueError("内置处理应记录真实输入，不使用程序版本")
        elif self.programId is None and (self.protocol, self.callback, self.action) != ("arp", "on_request", "ignore"):
            raise ValueError("仅关闭 ARP 应答可省略程序版本")
        return self


class Arp(Data):
    op: Text
    targetIp: IPv4
    portId: Id
    outcome: Text


class Switch(Data):
    observations: Observations | None = None
    vlan: int | None = Field(default=None, ge=1, le=4094)
    inputs: dict[Id, JsonValue] | None = None
    srcMac: Mac
    dstMac: Mac
    ingress: Id
    outputs: list[Id]
    learn: bool
    programId: Id
    reason: Text


class Advertisement(Model):
    prefix: Prefix
    metric: Metric


class Decision(Model):
    observations: Observations | None = None
    inputs: dict[Id, JsonValue] | None = None
    decisionMetric: Metric | None = None
    prefix: Prefix
    advertised: Metric
    interfaceCost: Annotated[int, Field(ge=1, le=1)] | None = None
    candidate: Metric
    action: Literal["install", "refresh", "ignore", "invalidate"]
    reason: Text
    programId: Id


class Rip[Entry](Data):
    neighborIp: IPv4
    payloadHex: Hex
    entries: list[Entry]


class RouteChange(Data):
    prefix: Prefix
    before: RouteRow | None
    after: RouteRow | None
    reason: Text
    causeSeq: PositiveInt | None


class Header(Model):
    hex: str = Field(pattern=r"^[0-9A-Fa-f]{40}$")
    src: IPv4
    dst: IPv4
    ttl: Byte
    protocol: Byte
    ident: Word
    len: int = Field(ge=20, le=65535)
    df: bool
    mf: bool
    offset: int = Field(ge=0, le=8191)
    checksum: Word


class Forward(Data):
    ingress: Id
    egress: Id
    mtu: Mtu
    route: RouteRow | None
    headerIn: Header
    headersOut: list[Header] = Field(min_length=1)


class Reassembled(Data):
    ident: Word
    ranges: list[ByteRange]
    payloadBytes: PositiveInt
    relatedSeq: list[PositiveInt] = Field(default_factory=list)


class Icmp(Data):
    type: Byte
    code: Byte
    phase: Literal["generated", "received", "undeliverable"]
    mtu: Mtu | None


class Dns(Data):
    phase: Literal["query", "received", "reply", "returned", "ignored"]
    name: DnsName
    txid: Word
    address: IPv4 | None
    raw: Hex


class Echo(Data):
    phase: Literal["request", "received", "reply", "ignored", "returned"]
    identifier: Word
    sequence: Word
    payloadBytes: Annotated[int, Field(ge=4, le=1472)]


class Reason(Data):
    reason: Text


class Deliver(Data):
    dst: IPv4
    ipBytes: IpBytes | None


class ExtensionIO(Model):
    values: Values
    hex: str = Field(pattern=r"^(?:[0-9a-f]{2})*$", max_length=4096)


class CallSite(Model):
    now_ms: int = Field(ge=0, le=120_000)
    node_id: Id
    port_id: Id
    role: Literal["send", "receive"]


class VlanSite(CallSite, VlanPort):
    pass


class ServiceSite(CallSite):
    initiator: bool
    local_ip: IPv4
    peer_ip: IPv4
    local_port: Number
    peer_port: Number
    packet_id: PositiveInt
    flow_id: Id
    ordinal: PositiveInt
    upper: Id | None
    lower: Id
    close: bool
    opened: bool


class Invocation(Model):
    meta: VlanSite | ServiceSite
    timerKey: Id | None
    count: int = Field(ge=1, le=16)


class ExtensionCall(Data):
    callSeq: PositiveInt | None = None
    invocation: Invocation | None = None
    observations: Observations | None = None
    protocol: Id
    name: Label
    layer: Layer
    lower: Id
    role: Literal["send", "receive"]
    callback: Literal["on_send", "on_receive", "on_timer"]
    programId: Id | None
    action: Literal["down", "up", "wait", "cancel", "drop", "observe"]
    note: str = Field(max_length=160)
    key: Id | None = None
    delayMs: int | None = Field(default=None, ge=1, le=1500)
    close: bool = False
    opened: bool = False
    inputs: ExtensionIO | None = None
    outputs: ExtensionIO | None = None

    @model_validator(mode="after")
    def valid(self):
        if self.callSeq is not None and (self.inputs is None or self.programId is None):
            raise ValueError("调用索引必须有实际版本与输入")
        if self.invocation is not None and (not self.callSeq or self.invocation.meta.role != self.role
                or (self.callback == "on_timer") != (self.invocation.timerKey is not None)
                or (self.lower == "bridge") != isinstance(self.invocation.meta, VlanSite)):
            raise ValueError("调用上下文、方向或定时器不匹配")
        if self.patch or (self.inputs is None) != (self.outputs is None):
            raise ValueError("扩展事件只能记录完整的输入输出")
        if self.callback != "on_timer" and self.callback != "on_" + self.role:
            raise ValueError("调用角色不符")
        if (self.programId is None and self.action != "drop"
                or (self.action == "wait") != (self.delayMs is not None)
                or self.action in ("wait", "cancel") and not self.key
                or self.close and self.action != "down"):
            raise ValueError("扩展动作参数无效")
        return self


class Record[Kind, Payload](Model):
    seq: PositiveInt
    tMs: NonNegativeInt
    kind: Kind
    nodeId: Id | None
    portId: Id | None
    traceId: Text
    parentSeq: PositiveInt | None
    data: Payload


Event = Annotated[
    Record[Literal["HANDOFF"], Handoff]
    | Record[Literal["LAB_INPUT"], LabInput]
    | Record[Literal["LAB_OUTPUT"], LabOutput]
    | Record[Literal["TRIGGER"], Trigger]
    | Record[Literal["CONTROL"], ControlEvent]
    | Record[Literal["LINK"], LinkChange]
    | Record[Literal["PROTOCOL"], ProtocolDecision]
    | Record[Literal["PROTOCOL_OFF"], ProtocolOff]
    | Record[Literal["EXTENSION"], ExtensionCall]
    | Record[Literal["SEND"], Send]
    | Record[Literal["BLOCKED"], Blocked]
    | Record[Literal["SUBNET"], Subnet]
    | Record[Literal["TX"], Transmission]
    | Record[Literal["RX"], Frame]
    | Record[Literal["WIRE_DROP"], WireDrop]
    | Record[Literal["ARP"], Arp]
    | Record[Literal["SWITCH"], Switch]
    | Record[Literal["RIP_TX"], Rip[Advertisement]]
    | Record[Literal["RIP_RX"], Rip[Decision]]
    | Record[Literal["ROUTE"], RouteChange]
    | Record[Literal["FORWARD", "SPLIT"], Forward]
    | Record[Literal["REASSEMBLED"], Reassembled]
    | Record[Literal["ICMP"], Icmp]
    | Record[Literal["ECHO"], Echo]
    | Record[Literal["DNS"], Dns]
    | Record[Literal["DROP", "LOST"], Reason]
    | Record[Literal["DELIVER"], Deliver],
    Field(discriminator="kind"),
]
