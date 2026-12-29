"""Manual, in-memory context for protocol unit tests. No queue, clock loop or I/O."""

from collections.abc import Iterable, Iterator, Mapping
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import replace
from types import MappingProxyType

from . import _fields
from ._requests import copy_event, timer_key
from .devices import EventKind, Port, TraceHandle
from .protocols import check_protocol


class RecordingContext:
    """Feed callbacks explicitly, then inspect the stack's requests in this context."""

    def __init__(self, node_id: str, ports: Iterable[Port], now_ms: int = 0, *, policies=None, traffic=None,
                 disabled=(), capture_builtins=False):
        _fields.identifier(node_id)
        self._node_id = node_id
        self._now_ms = _fields.integer(now_ms, "now_ms", -10_000, 120_000)
        self._policies = dict(policies or {})
        self.disabled = frozenset(disabled)
        self.capture_builtins = capture_builtins
        self.observations = []
        self._traffic = None if traffic is None else MappingProxyType(dict(traffic))
        self._ports: dict[str, Port] = {}
        for port in ports:
            if not isinstance(port, Port):
                raise TypeError("ports 应包含 Port 实例")
            if port.id in self._ports:
                raise ValueError("本机端口 ID 重复")
            self._ports[port.id] = port
        self._ports = dict(sorted(self._ports.items()))
        self.sent: list[tuple[str, bytes]] = []
        self.wire_drops: list[tuple[str, bytes, str]] = []
        self.timers: dict[str, int] = {}
        self.events: list[tuple[EventKind, dict]] = []
        self._traces: set[TraceHandle] = set()
        self.start_trace()

    @property
    def node_id(self) -> str:
        return self._node_id

    @property
    def traffic(self):
        return self._traffic

    @property
    def now_ms(self) -> int:
        return self._now_ms

    @property
    def ports(self) -> Mapping[str, Port]:
        return MappingProxyType(self._ports)

    def advance_to(self, now_ms: int) -> None:
        """Move virtual time only. The test decides when to feed each callback."""
        self._now_ms = _fields.integer(now_ms, "now_ms", self.now_ms, 120_000)

    def set_link(self, port_id: str, up: bool) -> bool:
        """Return whether the caller should notify the stack with on_link."""
        port = self._port(port_id)
        self._ports[port_id] = replace(port, up=up)
        return port.up != up

    def _port(self, port_id: object) -> Port:
        if type(port_id) is not str or port_id not in self._ports:
            raise ValueError("未知的本机端口")
        return self._ports[port_id]

    def send(self, port_id: str, raw: bytes) -> None:
        port = self._port(port_id)
        if type(raw) is not bytes:
            raise TypeError("线上帧必须是 bytes")
        if port.up:
            self.sent.append((port_id, raw))
        else:
            self.wire_drops.append((port_id, raw, "link_down"))

    def after(self, key: str, delay_ms: int) -> None:
        timer_key(key)
        if type(delay_ms) is not int or delay_ms < 1:
            raise ValueError("delay_ms 必须是正整数")
        self.timers[key] = self.now_ms + delay_ms

    def cancel(self, key: str) -> None:
        timer_key(key)
        self.timers.pop(key, None)

    def emit(self, kind: EventKind, data: Mapping[str, object]) -> None:
        """Record a JSON copy of a local request, before the runner adds event metadata."""
        self.events.append((kind, copy_event(self.node_id, self._port, kind, data)))

    def use_explicit_arp(self) -> None:
        """The manual context never intercepts ARP frames."""

    def allow_protocol(self, protocol, role, *, port_id=None):
        if port_id is not None:
            self._port(port_id)
        if (protocol, role) not in self.disabled:
            return True
        self.events.append(("PROTOCOL_OFF", dict(protocol=protocol, role=role)))
        return False

    def observe_builtin(self, protocol, role, callback, *, inputs, result, port_id=None):
        if port_id is not None:
            self._port(port_id)
        if self.capture_builtins:
            self.observations.append(deepcopy(dict(protocol=protocol, role=role, callback=callback,
                                                   inputs=dict(inputs, now_ms=self.now_ms),
                                                   result=dict(result), portId=port_id)))

    def decide(self, protocol: str, role: str, callback: str, *,
               port_id=None, validate=None, **inputs) -> dict | None:
        """Exercise an extra stack role using a pre-instantiated local program."""
        if (protocol, role) in self.disabled:
            raise ValueError("停用的角色不能执行")
        if port_id is not None:
            self._port(port_id)
        program = self._policies.get((protocol, role))
        if program is None:
            return None
        if (protocol, role, callback) == ("arp", "initiator", "on_reply") and not hasattr(program, callback):
            return None
        result = check_protocol(program, protocol, role, callback, now_ms=self.now_ms, **inputs)
        if validate is not None:
            validate(result)
        return result

    def start_trace(self) -> None:
        self._active = TraceHandle()
        self._traces.add(self._active)

    def capture(self) -> TraceHandle:
        return self._active

    @contextmanager
    def resume(self, handle: TraceHandle) -> Iterator[None]:
        if handle not in self._traces:
            raise ValueError("不能恢复其他设备或其他轮次的追踪")
        previous, self._active = self._active, handle
        try:
            yield
        finally:
            self._active = previous
