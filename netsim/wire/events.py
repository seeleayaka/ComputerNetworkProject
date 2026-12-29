"""Initial state, allowed replacements, and the payload for every v1 event."""

from typing import Annotated, Literal

from pydantic import AfterValidator, Field, JsonValue, NonNegativeInt, PositiveInt, model_validator

from netsim.api.protocols import callbacks

from .common import ID_PATTERN, LIMITS, Id, IPv4, Mac, Model, Prefix, Text
from .library import ProtocolName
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
    ipBytes: IpBytes
    ttl: Ttl
    df: bool
    traffic: Traffic | None = None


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
    protocol: ProtocolName
    role: Literal["initiator", "responder", "send", "forward", "receive"]

    @model_validator(mode="after")
    def check_stop(self):
        callbacks(self.protocol, self.role)
        if self.patch:
            raise ValueError("关闭协议不能更新设备状态")
        return self


class ProtocolDecision(Data):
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
        spec = next((s for s in callbacks(self.protocol, self.role)
                     if s["callback"] == self.callback), None)
        if (not spec or self.action not in spec.get("actions", ())
                or self.outputs.keys() != set(spec["outputs"]) - {"action", "reason"}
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
    inputs: dict[Id, JsonValue] | None = None
    decisionMetric: Metric | None = None
    prefix: Prefix
    advertised: Metric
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
    route: RouteRow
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
    ipBytes: IpBytes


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
    Record[Literal["LINK"], LinkChange]
    | Record[Literal["PROTOCOL"], ProtocolDecision]
    | Record[Literal["PROTOCOL_OFF"], ProtocolOff]
    | Record[Literal["SEND"], Send]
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
