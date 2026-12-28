"""Manual, in-memory context for protocol unit tests. No queue, clock loop or I/O."""

import json
from collections.abc import Iterable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import replace
from types import MappingProxyType
from typing import get_args

from . import _fields
from .devices import EventKind, Port, TraceHandle


def _timer_key(key: str) -> None:
    if type(key) is not str or not key.strip():
        raise ValueError("定时器键不能为空")


class RecordingContext:
    """Feed callbacks explicitly, then inspect the stack's requests in this context."""

    def __init__(self, node_id: str, ports: Iterable[Port], now_ms: int = 0):
        _fields.identifier(node_id)
        self._node_id = node_id
        self._now_ms = _fields.integer(now_ms, "now_ms", -10_000, 120_000)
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
        _timer_key(key)
        if type(delay_ms) is not int or delay_ms < 1:
            raise ValueError("delay_ms 必须是正整数")
        self.timers[key] = self.now_ms + delay_ms

    def cancel(self, key: str) -> None:
        _timer_key(key)
        self.timers.pop(key, None)

    def emit(self, kind: EventKind, data: Mapping[str, object]) -> None:
        """Record a JSON copy of a local request, before the runner adds event metadata."""
        if kind not in get_args(EventKind) or not isinstance(data, Mapping):
            raise ValueError("仅允许协议观测事件及数据映射")
        metadata = {
            "seq", "tMs", "kind", "nodeId", "traceId", "parentSeq", "causeSeq", "relatedSeq", "programId"
        }
        if metadata & data.keys():
            raise ValueError("事件归属和时序由 runner 填写")
        if kind == "RIP_RX":
            entries = data.get("entries")
            if type(entries) is not list or any(type(e) is not dict or "programId" in e for e in entries):
                raise ValueError("RIP_RX 需传入条目列表，每项 programId 由 runner 填写")
        for field in ("portId", "ingress", "egress"):
            if field in data:
                self._port(data[field])
        if kind == "SWITCH":
            outputs = data.get("outputs")
            if type(outputs) is not list:
                raise ValueError("SWITCH 需要输出端口列表")
            for output in outputs:
                self._port(output)
        local = {f"/nodes/{self.node_id}/{table}" for table in ("fdb", "arp", "routes", "reassembly")}
        changes = data.get("patch", [])
        if type(changes) is not list:
            raise ValueError("patch 应为按序替换列表")
        for change in changes:
            if (type(change) is not dict or set(change) != {"path", "value"}
                    or change["path"] not in local or type(change["value"]) is not list):
                raise ValueError("patch 仅可替换本机协议表")
        self.events.append((kind, json.loads(json.dumps(dict(data), allow_nan=False))))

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
