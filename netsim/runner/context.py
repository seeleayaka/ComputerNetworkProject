"""Per-device view of a single run. Never give the stack another device."""
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import replace
from types import MappingProxyType

from netsim.api import EventKind, Port, TraceHandle
from netsim.api._requests import copy_event, timer_key
from netsim.core.clock import TIMER
from netsim.wire.calls import verify_call
from netsim.wire.lab import participants, selected
from netsim.wire.runtime import options
from netsim.wire.library import DEVICE_ROLES, active_roles, effective_bindings

from . import line
from . import handoff
from .programs import LocalPrograms, readings
from .extensions import LocalExtensions
from .replay import Trace
from .roles import PendingRequest, accept_arp, decision_data, output


class Context:
    def __init__(self, engine, node, ports, project):
        self._engine = engine
        self._enabled = participants(project["lab"]["enabled"]) if project.get("lab") else None
        self._id = node["id"]
        self.configuration = options(project, self._id)
        self.suspended = {}
        self.explicit_network = ((project.get("runtime") or {}).get("addressing", "explicit") == "explicit"
                                 and project.get("runtime") is not None)
        self._versions = effective_bindings(project, node)
        self._roles = active_roles(project, node)
        self._supported = DEVICE_ROLES[node["type"]]
        self._disabled = {(p, r) for p, choices in node.get("protocolRoles", {}).items()
                          for r, version in choices.items() if version is None and selected(project, p)}
        self.disabled_slot = next((p for p, r in self._disabled
                                   if (p, r) in (("rip", "receive"), ("bridge", "forward"))), None)
        slot = {"switch": "bridge", "router": "rip"}.get(node["type"])
        if slot and (not self.participates(slot) or slot == "rip" and slot not in self._versions):
            self.disabled_slot = slot
        library = project.get("protocols")
        self._programs = (LocalPrograms(dict(library, roles=self._roles), self._id, shared=self.explicit_network)
                          if library and self._roles else None)
        self._arp = "arp" in self._roles
        self._ports = ports
        self._view = MappingProxyType(ports)
        self._timers = {}
        self._handles = {}
        self._active = engine.replay.control()
        self._ingress = None
        self._arp_frame = None
        self.capture_inputs = project["settings"].get("captureInputs", False)
        self.capture_builtins = project["settings"].get("captureBuiltins", False)
        self.extensions = LocalExtensions(self, project, node) if project.get("extensions") else None
        self._calls = []
        self.bound_programs = {}
        self.input_port = None
        self.destination_mac = None

    def attach_programs(self, bindings):
        self.bound_programs = bindings
        if self._programs:
            self._programs.attach(bindings, self._versions)

    @property
    def node_id(self) -> str:
        return self._id

    @property
    def now_ms(self) -> int:
        return self._engine.clock.now_ms

    @property
    def ports(self) -> Mapping[str, Port]:
        return self._view

    @property
    def local_destination(self):
        lab = self._engine.lab
        ends = lab.endpoints.get(self._active.key) if lab else None
        return bool(ends and ends[1][0] == self._id)

    @property
    def traffic(self):
        """Only this trace's service configuration, never the plan or the next packet."""
        return self._engine.traffic.get(self._active.key)

    def _port(self, name) -> Port:
        if type(name) is not str or name not in self._ports:
            raise ValueError("未知的本机端口")
        return self._ports[name]

    def _call(self, trace: Trace, port_id, callback, *args):
        previous = self._active, self._ingress, self._arp_frame
        pending, self._calls = self._calls, []
        self._active, self._ingress, self._arp_frame = trace, port_id, None
        try:
            if callback(*args) is not None:
                raise TypeError("设备栈回调应返回 None")
            self._check_pending()
            if self._calls:
                raise ValueError("设备尚有未关联到观测事件的程序调用")
        finally:
            self._calls = pending
            self._active, self._ingress, self._arp_frame = previous

    def observe_binding(self, protocol, inputs, result):
        # Each invocation belongs to this device callback only. Keep the values
        # before the stack applies learning or route changes to its own tables.
        self._calls.append((protocol, output(inputs), output(result), readings(self.bound_programs.get(protocol))))

    def _attach_calls(self, protocol, rows):
        if len(rows) != len(self._calls):
            raise ValueError("程序调用与观测事件数量不符")
        for row, (actual, inputs, result, samples) in zip(rows, self._calls, strict=True):
            if actual != protocol or any(row.get(k) != v for k, v in result.items() if k != "metric"):
                raise ValueError("程序决策与观测事件不符")
            row["inputs"] = inputs
            if samples:
                row["observations"] = samples
            if protocol == "rip":
                row["decisionMetric"] = result["metric"]
        self._calls.clear()

    def _check_pending(self):
        if self._arp_frame is not None and isinstance(self._arp_frame[1], PendingRequest):
            raise ValueError("ARP 请求必须紧接同一出口的帧")

    def use_explicit_arp(self):
        """A stack with programmable Ethernet dispatches ARP after decoding."""
        self._arp = False

    def transfer(self, port_id, service, raw, *, target=None, opened=False):
        handoff.transfer(self, port_id, service, raw, target=target, opened=opened)

    def neighbor(self, port_id, target):
        """Resolve a declared adjacency only. No ARP traffic or cache entry."""
        peer = self._engine.lab.neighbor((self.node_id, port_id), target)
        node, pid = peer or (None, None)
        mac = self._engine.ports[node][pid].mac if peer else None
        data = dict(service="neighbor", phase="resolve", targetIp=target, mac=mac,
                    peer=dict(nodeId=node, portId=pid) if peer else None)
        self._active = self._engine.replay.record("HANDOFF", self.node_id, port_id, data, self._active)
        if not mac:
            self.emit("DROP", dict(reason="neighbor_not_found"))
        return mac

    @property
    def layer_experiment(self):
        return self._enabled is not None

    def participates(self, protocol):
        if protocol == "rip" and not self.configuration.get("rip", {}).get("enabled", True):
            return False
        return self._enabled is None or protocol in self._enabled

    def allow_protocol(self, protocol, role, *, port_id=None):
        if not self.participates(protocol):
            raise ValueError(f"未选配的协议被调用 {protocol}")
        if role not in self._supported.get(protocol, ()):
            raise ValueError("设备不支持该协议角色")
        if (protocol, role) not in self._disabled and protocol not in self.suspended:
            return True
        port = self._ingress if port_id is None else self._port(port_id).id
        self.record_off(protocol, role, port)
        return False

    def record_off(self, protocol, role, port):
        data = dict(protocol=protocol, role=role)
        if protocol in self.suspended:
            data["controlSeq"] = self.suspended[protocol]
        self._record_service("PROTOCOL_OFF", port, data)

    def observe_builtin(self, protocol, role, callback, *, inputs, result, port_id=None):
        if not self.capture_builtins:
            return
        if (role not in self._supported.get(protocol, ()) or (protocol, role) in self._disabled
                or (protocol, role) in (("bridge", "forward"), ("rip", "receive"))
                or (role in self._roles.get(protocol, {}) and callback != "on_reply")):
            raise ValueError("该角色未使用内置处理")
        port = self._ingress if port_id is None else self._port(port_id).id
        fields = output(dict(inputs, now_ms=self.now_ms))
        actual = output(result)
        verify_call(protocol, role, callback, fields, actual)
        data = dict(protocol=protocol, role=role, callback=callback, programId=None,
                    builtin=True, inputs=fields, action=actual.pop("action"),
                    reason=actual.pop("reason"), outputs=actual)
        self._record_service("PROTOCOL", port, data)

    def decide(self, protocol, role, callback, *, port_id=None, validate=None, **inputs):
        port = self._ingress if port_id is None else self._port(port_id).id
        return self._decide(port, protocol, role, callback, validate=validate, **inputs)

    def _decide(self, port, protocol, role, callback, *, validate=None, **inputs):
        if (protocol, role) in self._disabled:
            raise ValueError("已关闭的协议角色不能执行")
        if self._programs is None:
            return None
        result = self._programs.invoke(protocol, role, callback, validate=validate, now_ms=self.now_ms, **inputs)
        if result is not None:
            data = decision_data(self._programs, protocol, role, callback, result)
            if self.capture_inputs and data["programId"] is not None:
                data["inputs"] = output(dict(**inputs, now_ms=self.now_ms))
                if self._programs.observations:
                    data["observations"] = self._programs.observations
            self._record_service("PROTOCOL", port, data)
        return result

    def _record_service(self, kind, port, data):
        if (data["protocol"] == "ethernet" and data["role"] == "send" and self._arp_frame is not None
                and self._arp_frame[0] == port and isinstance(self._arp_frame[1], Trace)):
            # Keep the ARP control trace through encoding. A queued data
            # fragment must retain its own split and packet identity.
            encoded = self._engine.replay.record(kind, self._id, port, data, self._arp_frame[1])
            self._arp_frame = port, encoded
            self._active = replace(self._active, parent=encoded.parent)
        else:
            self._active = self._engine.replay.record(kind, self._id, port, data, self._active)

    def receive(self, port_id, raw):
        signal = self._active.levels
        if self.participates("line") and (self._enabled is not None or signal is not None or self.capture_builtins
                                          or "receive" in self._roles.get("line", {})):
            self._active = replace(self._active, levels=None)
            if reason := line.decode(self, port_id, signal if signal is not None else raw, raw):
                self._active = self._engine.replay.record("DROP", self._id, port_id, dict(reason=reason),
                                                          self._active)
                return
        if self._engine.lab and self._engine.lab.receive(self, port_id, raw):
            return
        if not self._arp or accept_arp(self, self._ports[port_id], raw):
            return self._engine.stacks[self._id].on_frame(port_id, raw)

    def send(self, port_id: str, raw: bytes) -> None:
        port = self._port(port_id)
        if type(raw) is not bytes:
            raise TypeError("线上帧必须是 bytes")
        if not raw:
            raise ValueError("线上帧不能为空")
        trace = self._active
        if self._arp_frame is not None and self._arp_frame[0] == port_id:
            trace = self._arp_frame[1]
            self._arp_frame = None
            if isinstance(trace, PendingRequest):
                trace.check(port, raw)
                fields = trace.fields
                choice = self._decide(port_id, "arp", "initiator", "on_resolve",
                                      local_ip=port.ip, target_ip=fields["targetIp"])
                if choice["action"] == "skip":
                    fields["outcome"] = "skipped"
                trace = self._engine.replay.record("ARP", self._id, port_id, fields, self._active)
                self._active = replace(self._active, parent=trace.parent)
                if choice["action"] == "skip":
                    return
        self._check_pending()
        if self.participates("line") and (self._enabled is not None or self.capture_builtins
                                          or "send" in self._roles.get("line", {})):
            # Keep siblings of a flood or split independent. An ARP lookup
            # may also have handed us a dedicated control trace above.
            previous, self._active = self._active, trace
            try:
                levels, reason = line.encode(self, port_id, raw)
                if reason:
                    self._engine.replay.record("DROP", self._id, port_id, dict(reason=reason), self._active)
                    return
                trace = replace(self._active, levels=levels)
            finally:
                self._active = previous
        self._engine.send((self._id, port_id), raw, trace)

    def after(self, key: str, delay_ms: int) -> None:
        timer_key(key)
        if type(delay_ms) is not int or delay_ms < 1:
            raise ValueError("delay_ms 必须是正整数")
        ticket = object()
        trace = self._active
        # v1 protocol waits are bounded (ARP 1500, reassembly 1000).
        # Maintenance timers like cache aging should not keep a run alive.
        waiting = trace.key in self._engine.replay.packets and (key.startswith("wait:") or delay_ms <= 1500)
        port_id = next(iter(self._ports)) if key.startswith("ext:") and self.extensions else None

        def fire():
            if self._timers.get(key, (None,))[0] is not ticket:
                return
            del self._timers[key]
            pending = waiting or self.explicit_network and key.startswith("wait:")
            cause = trace if pending else replace(self._engine.replay.control(), parent=trace.parent)
            self._call(cause, port_id, self._engine.stacks[self._id].on_timer, key)

        self._engine.clock.at(self.now_ms + delay_ms, TIMER, fire)
        self._timers[key] = (ticket, waiting)

    def cancel(self, key: str) -> None:
        timer_key(key)
        self._timers.pop(key, None)

    def _waiting(self):
        return any(waiting for _, waiting in self._timers.values())

    def capture(self) -> TraceHandle:
        handle = TraceHandle()
        self._handles[handle] = self._active, self._ingress
        return handle

    @contextmanager
    def resume(self, handle: TraceHandle) -> Iterator[None]:
        if handle not in self._handles:
            raise ValueError("不能恢复其他设备或其他轮次的追踪")
        previous = self._active, self._ingress, self._arp_frame
        self._active, self._ingress = self._handles[handle]
        self._arp_frame = None
        # When an ARP reply unblocks its own datagram, keep the original
        # data path but reference the reply as the immediate cause.
        current = previous[0]
        if (current.key == self._active.key and current.parent is not None
                and self._engine.replay.events[current.parent - 1]["kind"] == "ARP"):
            self._active = replace(self._active, parent=current.parent)
        try:
            yield
            self._check_pending()
        finally:
            self._active, self._ingress, self._arp_frame = previous

    def emit(self, kind: EventKind, data: Mapping[str, object]) -> None:
        self._check_pending()
        fields = copy_event(self._id, self._port, kind, data)
        if kind == "SWITCH":
            fields["programId"] = self._versions["bridge"]
            if self.capture_inputs:
                self._attach_calls("bridge", [fields])
        elif kind == "RIP_RX":
            if self.capture_inputs:
                self._attach_calls("rip", fields["entries"])
            for entry in fields["entries"]:
                entry["programId"] = self._versions["rip"]
        elif kind == "ROUTE":
            fields["causeSeq"] = self._active.parent
        port = fields.get("portId", fields.get("ingress", self._ingress))
        if kind == "RIP_TX":
            fields.pop("portId", None)
        if (self._arp and kind == "ARP" and fields["op"] == "request" and fields["outcome"] == "sent"
                and "initiator" in self._roles.get("arp", {})):
            self._arp_frame = port, PendingRequest(fields)
            return
        recorded = self._engine.replay.record(kind, self._id, port, fields, self._active)
        self._arp_frame = None
        if kind == "ARP" and fields["outcome"] == "sent":
            # Only the ARP frame is control traffic. A single routing callback
            # can still capture later fragments for the same pending lookup.
            self._arp_frame = port, recorded
            self._active = replace(self._active, parent=recorded.parent)
        else:
            self._active = recorded
