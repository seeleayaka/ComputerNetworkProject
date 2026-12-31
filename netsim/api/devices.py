"""Public device contracts and per-run assembly for pre-instantiated local policies."""

import inspect
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal, Protocol, cast, runtime_checkable

from . import _fields
from .decisions import (
    BridgeDecision, BridgeProgram, Frame, RipDecision, RipEntry, RipProgram,
    Route, check_bridge, check_rip,
)
from .protocols import CORE_ROLES, callbacks

DeviceType = Literal["host", "switch", "router"]
EventKind = Literal[
    "SUBNET", "ARP", "SWITCH", "RIP_TX", "RIP_RX", "ROUTE", "FORWARD", "SPLIT",
    "REASSEMBLED", "ICMP", "ECHO", "DNS", "DROP", "DELIVER",
]
type Bindings = Mapping[str, BridgeProgram | RipProgram]


@dataclass(frozen=True, slots=True)
class Port:
    id: str
    medium: Literal["ethernet", "ppp"]
    up: bool
    mac: str | None = None
    ip: str | None = None
    bits: int | None = None
    gateway: str | None = None
    mtu: int = 1500

    def __post_init__(self) -> None:
        _fields.identifier(self.id)
        if self.medium not in ("ethernet", "ppp") or type(self.up) is not bool:
            raise ValueError("端口介质或通断状态无效")
        _fields.integer(self.mtu, "mtu", 68, 1500)
        if self.mac is not None:
            _fields.mac(self.mac)
            if self.medium != "ethernet" or int(self.mac[:2], 16) & 1:
                raise ValueError("仅以太网可设置单播 MAC")
        if (self.ip is None) != (self.bits is None):
            raise ValueError("运行时 IPv4 地址与前缀长度需成对提供")
        if self.ip is not None:
            _fields.ipv4(self.ip)
            _fields.integer(self.bits, "bits", 0, 32)
        if self.gateway is not None:
            _fields.ipv4(self.gateway)
            if self.medium != "ethernet":
                raise ValueError("仅以太网主机可设置网关")


class TraceHandle:
    """Opaque device-local handle. No protocol or packet fields are exposed."""

    __slots__ = ()


@runtime_checkable
class DeviceContext(Protocol):
    @property
    def node_id(self) -> str: ...
    @property
    def now_ms(self) -> int: ...
    @property
    def ports(self) -> Mapping[str, Port]: ...
    @property
    def traffic(self) -> Mapping[str, str | int | bool | None] | None: ...
    @property
    def capture_builtins(self) -> bool: ...

    def allow_protocol(self, protocol: str, role: str, *, port_id: str | None = None) -> bool:
        """Check one actual service request, recording an explicit local stop."""
        ...
    def observe_builtin(self, protocol: str, role: str, callback: str, *,
                        inputs: Mapping, result: Mapping, port_id: str | None = None) -> None: ...
    def send(self, port_id: str, raw: bytes) -> None: ...
    def after(self, key: str, delay_ms: int) -> None: ...
    def cancel(self, key: str) -> None: ...
    def emit(self, kind: EventKind, data: Mapping[str, object]) -> None: ...
    def use_explicit_arp(self) -> None:
        """Opt out of legacy ARP interception when the stack dispatches ARP itself."""
        ...

    def decide(self, protocol: str, role: str, callback: str, *, port_id: str | None = None,
               validate: Callable[[dict], None] | None = None, **inputs) -> dict | None: ...
    def capture(self) -> TraceHandle: ...
    def resume(self, handle: TraceHandle) -> AbstractContextManager[None]: ...


@runtime_checkable
class DeviceStack(Protocol):
    def on_start(self) -> None: ...
    def on_link(self, port_id: str, up: bool) -> None: ...
    def on_frame(self, port_id: str, raw: bytes) -> None: ...
    def on_timer(self, key: str) -> None: ...
    def on_send(self, flow_id: str, ordinal: int, packet_id: int, dst_ip: str,
                ip_bytes: int, ttl: int, df: bool) -> None: ...


class DeviceFactory(Protocol):
    def __call__(self, ctx: DeviceContext, bindings: Bindings, /) -> DeviceStack: ...


@dataclass(frozen=True, slots=True)
class _Bridge:
    ctx: DeviceContext
    program: BridgeProgram
    observe: Callable | None = None

    def on_frame(self, ingress: str, frame: Frame, ports: tuple[str, ...],
                 fdb: Mapping[str, str], now_ms: int, *, vlan_id=None) -> BridgeDecision:
        online = {p.id for p in self.ctx.ports.values() if p.up}
        vlan = getattr(getattr(self.ctx, "extensions", None), "vlan", None)
        if vlan:
            online = {p for p in online if vlan_id in vlan["ports"][p]["vlans"]}
        if set(ports) != online:
            raise ValueError("ports 应与本机在线口一致")
        decision = check_bridge(self.program, ingress, frame, ports, fdb, now_ms)
        if self.observe:
            # check_bridge presents an ordered port tuple even when the factory did not.
            self.observe("bridge", dict(ingress=ingress, frame=frame, ports=sorted(ports),
                                        fdb=fdb, now_ms=now_ms), decision)
        return decision


@dataclass(frozen=True, slots=True)
class _Rip:
    ctx: DeviceContext
    program: RipProgram
    observe: Callable | None = None

    def on_entry(self, ingress: str, neighbor_ip: str, entry: RipEntry,
                 current: Route | None, now_ms: int) -> RipDecision:
        port = self.ctx.ports.get(ingress)
        if port is None or not port.up or port.medium != "ppp":
            raise ValueError("RIP 入口必须是本机在线 PPP 端口")
        if current is not None and current.get("port") not in self.ctx.ports:
            raise ValueError("当前路由出口必须属于本机")
        decision = check_rip(self.program, ingress, neighbor_ip, entry, current, now_ms)
        if self.observe:
            self.observe("rip", dict(ingress=ingress, neighbor_ip=neighbor_ip, entry=entry,
                                     current=current, now_ms=now_ms), decision)
        return decision


def _signature(callback: object, name: str, count: int) -> None:
    if (not callable(callback) or inspect.iscoroutinefunction(callback)
            or inspect.isgeneratorfunction(callback) or inspect.isasyncgenfunction(callback)):
        raise TypeError(f"{name} 必须是同步回调")
    try:
        inspect.signature(callback).bind(*([None] * count))
    except (TypeError, ValueError) as exc:
        raise TypeError(f"{name} 应接受 {count} 个位置参数") from exc


def _bind(kind: DeviceType, ctx: DeviceContext, bindings: Bindings, observe=None, disabled_slot=None) -> Bindings:
    if kind == "host" and len(ctx.ports) != 1:
        raise ValueError("主机必须有且仅有一个端口")
    for name, port in ctx.ports.items():
        if name != port.id or (port.medium == "ppp" and kind != "router"):
            raise ValueError("端口标识或介质与设备不符")
        if (kind != "host" and port.gateway is not None) or (kind == "switch" and port.ip is not None):
            raise ValueError("设备端口地址不适用")
    slot = {"switch": "bridge", "router": "rip"}.get(kind)
    if disabled_slot is not None:
        if slot != disabled_slot or bindings:
            raise ValueError("关闭的协议槽与设备或实际绑定不符")
        return MappingProxyType({})
    if set(bindings) != ({slot} if slot else set()):
        raise ValueError(f"{kind} 的程序槽与 v1 不符")
    if slot is None:
        return MappingProxyType({})
    program = bindings[slot]
    if inspect.isclass(program):
        raise TypeError("bindings 应包含每台设备独立的 Program 实例")
    if slot == "bridge":
        _signature(getattr(program, "on_frame", None), "Program.on_frame", 5)
        return MappingProxyType({slot: _Bridge(ctx, cast(BridgeProgram, program), observe)})
    _signature(getattr(program, "on_entry", None), "Program.on_entry", 5)
    return MappingProxyType({slot: _Rip(ctx, cast(RipProgram, program), observe)})


class Registry:
    """Runner-owned factory collection. Construct a fresh registry for isolated tests."""

    def __init__(self) -> None:
        self._factories: dict[DeviceType, DeviceFactory] = {}
        self._supported = set(CORE_ROLES)
        self._traffic: set[str] = set()
        self._device_roles = False
        self.native = None

    def support_native(self, service) -> None:
        """Register the local stack's real port codecs, independently of IP traffic."""
        if self.native is not None:
            raise ValueError("本层输入服务已注册")
        _signature(service.inject, "inject", 4)
        _signature(service.receive, "receive", 3)
        self.native = service

    def support_device_roles(self) -> None:
        """Opt in to per-device gates and native service observations together."""
        if self._device_roles:
            raise ValueError("设备协议选择已注册")
        self._device_roles = True

    @property
    def supports_device_roles(self) -> bool:
        return self._device_roles

    def support_dns(self) -> None:
        """Advertise DNS traffic and its two services as one stack capability."""
        if "dns" in self._traffic or any(p == "dns" for p, _ in self._supported):
            raise ValueError("DNS 服务已经注册")
        self.support_traffic("dns")
        self.support("dns", "initiator")
        self.support("dns", "responder")

    def support_traffic(self, kind: str) -> None:
        """Opt in explicitly so an older stack cannot silently send legacy UDP."""
        if kind not in ("udp", "echo", "dns", "extension", "ipv4") or kind in self._traffic:
            raise ValueError("业务类型未知或重复注册")
        self._traffic.add(kind)

    def supports_traffic(self, kind: str) -> bool:
        return kind in self._traffic

    def support(self, protocol: str, role: str) -> None:
        """Advertise an installed stack's integration, independently of device types."""
        callbacks(protocol, role)
        if (protocol, role) in self._supported:
            raise ValueError("该角色已经接入")
        self._supported.add((protocol, role))

    def supports(self, protocol: str, role: str) -> bool:
        return (protocol, role) in self._supported

    def register(self, type: DeviceType, factory: DeviceFactory) -> None:
        if type not in ("host", "switch", "router") or type in self._factories:
            raise ValueError("设备类型未知或重复注册")
        _signature(factory, "factory", 2)
        self._factories[type] = factory

    def build(self, type: DeviceType, ctx: DeviceContext, bindings: Bindings, *,
              observe=None, disabled_slot=None) -> DeviceStack:
        if type not in self._factories:
            raise ValueError("尚未注册该设备类型")
        if disabled_slot is not None and not self.supports_device_roles:
            raise ValueError("当前协议栈不支持停用本机协议")
        stack = self._factories[type](ctx, _bind(type, ctx, bindings, observe, disabled_slot))
        for name, count in (
            ("on_start", 0), ("on_link", 2), ("on_frame", 2), ("on_timer", 1), ("on_send", 7)
        ):
            _signature(getattr(stack, name, None), name, count)
        return stack


# The production runner starts one interpreter per round.
_registry = Registry()
register = _registry.register
build = _registry.build
