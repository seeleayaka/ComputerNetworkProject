"""Run a reviewed PDU codec in the worker. No network or clock access in the API."""
from copy import deepcopy
from dataclasses import replace
import re
from struct import Struct

from netsim.wire.common import ID_PATTERN, RESERVED
from netsim.wire.extensions import fits, interface
from .programs import _Source, _instantiate, readings

_FORMAT = {k: Struct("!" + v) for k, v in
           {"u8": "B", "u16": "H", "i16": "h", "u32": "I", "i32": "i"}.items()}


class Layout:
    """Default network order layout. A custom codec can ignore both helpers."""

    def __init__(self, fields):
        self.types = {f["key"]: f["type"] for f in fields}
        self.initial = {f["key"]: f["initial"] for f in fields}

    def check(self, fields):
        if (type(fields) is not dict or any(type(k) is not str or k not in self.types
                or not fits(self.types[k], v) for k, v in fields.items())):
            raise ValueError("字段未声明或超出范围")

    def pack(self, fields, payload=b""):
        self.check(fields)
        parts = []
        for key, kind in self.types.items():
            value = fields.get(key, self.initial[key])
            if kind == "text":
                text = value.encode("utf-8")
                parts.extend((_FORMAT["u16"].pack(len(text)), text))
            else:
                parts.append(_FORMAT[kind].pack(value))
        return b"".join(parts) + payload

    def unpack(self, raw):
        fields, pos = {}, 0
        for key, kind in self.types.items():
            codec = _FORMAT["u16" if kind == "text" else kind]
            if pos + codec.size > len(raw):
                raise ValueError("报头不完整")
            value, = codec.unpack_from(raw, pos)
            pos += codec.size
            if kind == "text":
                if value > 1024 or pos + value > len(raw):
                    raise ValueError("文本长度无效")
                text = raw[pos:pos + value].decode("utf-8")
                pos += value
                value = text
            fields[key] = value
        return fields, raw[pos:]


def _command(action, layout):
    if type(action) is not dict:
        raise ValueError
    kind = action["action"]
    required = {"down": {"raw"}, "up": {"payload"}, "wait": {"key", "delay"},
                "cancel": {"key"}, "observe": set(), "drop": {"note"}}[kind]
    allowed = required | {"note", "fields", "action"}
    if kind in ("up", "down"):
        allowed.add("opened")
    if kind == "down":
        allowed.add("close")
    if not required <= action.keys() <= allowed:
        raise ValueError
    layout.check(action.get("fields", {}))
    if kind in ("up", "down"):
        raw = action["payload" if kind == "up" else "raw"]
        if (type(raw) is not bytes or len(raw) > 2048 or (kind == "down" and not raw and not action.get("opened"))
                or (action.get("opened") and (raw or action.get("close")))):
            raise ValueError
    if type(action.get("close", False)) is not bool or type(action.get("opened", False)) is not bool:
        raise ValueError
    if "key" in action and (type(action["key"]) is not str or not re.fullmatch(ID_PATTERN, action["key"])
                            or action["key"] in RESERVED):
        raise ValueError
    if "delay" in action and (type(action["delay"]) is not int or not 1 <= action["delay"] <= 1500):
        raise ValueError
    note = action.get("note", "")
    if (type(note) is not str or len(note) > 160 or (kind == "drop" and (not note.strip() or note.startswith("disabled_")))
            or any(ord(c) < 32 for c in note)):
        raise ValueError
    note.encode("utf-8")
    return deepcopy(action)


class Programs:
    def __init__(self, items, node, choices):
        self.node, self.choices = node, choices
        self.items = {x["id"]: x for x in items}
        self.versions = {p["id"]: (i, j, p) for i, item in enumerate(items)
                         for j, p in enumerate(item["programs"])}
        self.layouts = {}
        self.instances = {}

    def layout(self, version):
        if version not in self.layouts:
            fields = interface(self.versions[version][2]["source"]).fields
            self.layouts[version] = Layout([f.model_dump() for f in fields])
        return self.layouts[version]

    def invoke(self, protocol, role, callback, values, raw, meta, *, key=None, capture=True):
        item = self.items[protocol]
        version = self.choices.get(protocol, {}).get(role, item[role])
        layout = self.layout(version or item[role])
        samples = {}
        if callback == "on_send":
            values = {**layout.initial, **values}
        if version is None:
            result = [dict(action="drop", note=f"extension_off_{protocol}_{role}")]
        else:
            if version not in self.instances:
                i, j, program = self.versions[version]
                origin = _Source(j, version, self.node, protocol, extension=i)
                # One instance per local version so the same TCP state can be
                # used for both directions. A separate version never shares it.
                specs = [dict(callback="on_send", inputs=range(3), optional=True),
                         dict(callback="on_receive", inputs=range(2), optional=True),
                         dict(callback="on_timer", inputs=range(2), optional=True)]
                helpers = {"pack_fields": layout.pack, "unpack_fields": layout.unpack}
                self.instances[version] = origin, _instantiate(origin, program["source"], specs, helpers=helpers)
            origin, program = self.instances[version]
            method = getattr(program, callback, None)
            if not callable(method):
                raise origin.error("PROGRAM_RUNTIME", f"当前版本缺少 {callback} 方法")
            args = {"on_send": (values.copy(), raw), "on_receive": (raw,), "on_timer": (key,)}[callback]
            response = method(*args, deepcopy(meta))
            samples = readings(program)
            try:
                if type(response) is dict:
                    response = [response]
                if type(response) is not list or not 1 <= len(response) <= 16:
                    raise ValueError
                result = [_command(a, layout) for a in response]
                if item["lower"] == "bridge":
                    expected = "down" if role == "send" else "up"
                    if len(result) != 1 or result[0]["action"] not in (expected, "drop"):
                        raise ValueError
                if any(a["action"] == "wait" for a in result) and not callable(getattr(program, "on_timer", None)):
                    raise ValueError
            except (TypeError, ValueError, KeyError, OverflowError, UnicodeError):
                line = getattr(getattr(method, "__code__", None), "co_firstlineno", None)
                raise origin.error("BAD_DECISION", f"{callback} 返回的动作、报文字节或字段无效", line) from None
        for a in result:
            event = dict(protocol=protocol, name=item["name"], layer=item["layer"], lower=item["lower"],
                         role=role, callback=callback, programId=version, action=a["action"], note=a.get("note", ""))
            if "key" in a or key:
                event["key"] = a.get("key", key)
            if "delay" in a:
                event["delayMs"] = a["delay"]
            if a.get("close"):
                event["close"] = True
            if a.get("opened"):
                event["opened"] = True
            if capture:
                if samples:
                    event["observations"], samples = samples, {}
                event["inputs"] = dict(values=values.copy(), hex=raw.hex())
                event["outputs"] = dict(values=a.get("fields", {}).copy(),
                                        hex=a.get("raw", a.get("payload", b"")).hex())
            yield event, a


class LocalExtensions(Programs):
    """Adapter for the device stack. Clock, actor and ancestry stay runner-owned."""

    def __init__(self, ctx, project, node):
        super().__init__([p for p in project["extensions"] if ctx.participates(p["id"])],
                         node["id"], node.get("extensionRoles", {}))
        self.ctx = ctx
        self.vlan = node.get("vlan") if ctx.participates("vlan") else None

    @property
    def session(self):
        return self.ctx._engine.sessions.get(self.ctx._active.key)

    def call(self, protocol, role, callback, port_id, *, values=None, raw=b"", key=None, **context):
        ctx = self.ctx
        if protocol in getattr(ctx, "suspended", {}):
            ctx.record_off(protocol, role, port_id)
            yield dict(action="drop", note=f"disabled_{protocol}_{role}")
            return
        meta = dict(context, now_ms=ctx.now_ms, node_id=self.node, port_id=port_id, role=role)
        # A single receive callback can both acknowledge the peer and pass
        # data upward. The ACK and its encoders are siblings of that delivery.
        received = ctx._active
        actions = list(self.invoke(protocol, role, callback, values or {}, raw, meta, key=key,
                                   capture=ctx.capture_inputs))
        first = len(ctx._engine.replay.events) + 1
        for i, (data, action) in enumerate(actions):
            if ctx.explicit_network and ctx.capture_inputs and data["programId"] is not None:
                data["callSeq"] = first
                if i == 0:
                    data["invocation"] = dict(meta=meta, count=len(actions), timerKey=key)
            trace = received if ctx._engine.lab and callback == "on_receive" and data["action"] == "up" else ctx._active
            if data["action"] == "down" and data["lower"] != "bridge":
                initiator = context["initiator"]
                trace = replace(trace, path=(self.node,), first=True, control=not initiator,
                                returning=not initiator, split=None)
            ctx._active = ctx._engine.replay.record("EXTENSION", ctx.node_id, port_id, data, trace)
            if data["action"] in ("observe", "cancel") and trace == received:
                received = ctx._active
            yield action


def _script(payload):
    """Run only the requested callbacks in fresh, per-device instances."""
    from netsim.wire import WireError

    protocol = payload["protocol"]
    actors, previous, steps = {}, [], []
    for i, call in enumerate(payload["calls"]):
        meta = call["meta"]
        node, role = meta["node_id"], meta["role"]
        if node not in actors:
            actors[node] = Programs(payload["extensions"], node, {})
        actor = actors[node]
        actor.choices[protocol] = {role: call["programId"]}
        raw = call["hex"]
        if ref := call.get("take"):
            source = previous[ref["step"]]
            index = ref["command"]
            if index >= len(source) or source[index]["action"] not in ("down", "up"):
                raise WireError("/extensions", f"第 {i + 1} 步引用的动作没有报文字节")
            raw = source[index]["outputs"]["hex"]
        outputs = []
        for event, _ in actor.invoke(protocol, role, call["callback"], call["values"], bytes.fromhex(raw),
                                     meta, key=call.get("timerKey")):
            outputs.append(event)
            steps.append(dict(nodeId=node, tMs=meta["now_ms"], inputIndex=i, data=event))
        previous.append(outputs)
    return dict(steps=steps)


def trial(payload):
    """An isolated duplex service. No topology, imported lower code or real I/O."""
    from functools import partial
    from netsim.core.clock import Clock, FRAME, TIMER
    from netsim.wire import WireError

    if "calls" in payload:
        return _script(payload)
    clock, timers, steps = Clock(max_tasks=512), {}, []
    actors = [Programs(payload["extensions"], node, {}) for node in ("Sender", "Receiver")]
    key = payload["protocol"]
    item = actors[0].items[key]
    ports = (payload["srcPort"], payload["dstPort"])
    ips = ("192.0.2.1", "192.0.2.2")

    def fire(token, ticket):
        if timers.get(token) is ticket:
            del timers[token]
            who, role, name = token
            invoke(who, role, b"", timer=name)

    def invoke(who, role, raw, *, timer=None, opened=False):
        actor = actors[who]
        peer = 1 - who
        meta = dict(role=role, initiator=who == 0, port_id="test", node_id=actor.node,
                    local_ip=ips[who], peer_ip=ips[peer], local_port=ports[who], peer_port=ports[peer],
                    packet_id=1, flow_id="trial", ordinal=1, upper=None, lower=item["lower"],
                    now_ms=clock.now_ms, close=False, opened=opened)
        if item["lower"] == "bridge":
            vlan = payload["values"].get("vid", actor.layout(item["send"]).initial.get("vid", 1))
            meta.update(mode="trunk", vlans=[vlan])
        values = payload["values"] if role == "send" and not timer else {}
        callback = "on_timer" if timer else "on_" + role
        for event, cmd in actor.invoke(key, role, callback, values, raw, meta, key=timer):
            if len(steps) >= 256:
                raise WireError("/extensions", "单项试验超过 256 个动作，请检查定时器或应答循环", "LIMIT")
            steps.append(dict(nodeId=actor.node, tMs=clock.now_ms, data=event))
            if cmd["action"] == "down":
                clock.at(clock.now_ms + 1, FRAME, partial(invoke, peer, "receive", cmd["raw"],
                                                          opened=cmd.get("opened", False)))
            if cmd["action"] in ("wait", "cancel"):
                token = who, role, cmd["key"]
                for caller in ("send", "receive"):
                    if item[caller] == item[role]:
                        timers.pop((who, caller, cmd["key"]), None)
                if cmd["action"] == "wait":
                    ticket = timers[token] = object()
                    clock.at(clock.now_ms + cmd["delay"], TIMER, partial(fire, token, ticket))

    invoke(0, "send", bytes.fromhex(payload["body"]))
    while clock.next_ms is not None:
        clock.run(clock.next_ms)
    return dict(steps=steps)
