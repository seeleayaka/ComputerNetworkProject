"""Layer-native inputs and one-shot event conditions on the shared clock."""
from dataclasses import replace
from functools import partial

from netsim.core.clock import APPLICATION, LINK_CHANGE
from netsim.wire.lab import matches

from .replay import Trace


class Lab:
    def __init__(self, engine, project, service):
        self.engine = engine
        self.service = service
        self.spec = project["lab"]
        self.enabled = set(self.spec["enabled"])
        self.types = {n["id"]: n["type"] for n in project["nodes"]}
        self.peers = {a: b for pair in engine.ends.values() for a, b in (pair, pair[::-1])}
        self.tasks = {}
        self.endpoints = {}
        self.numbers = {}
        self.conditions = {}
        self.sent = {}
        self.groups = {"actions": project["actions"], "flows": project["flows"], "inputs": self.spec["inputs"],
                       "controls": (project.get("runtime") or {}).get("controls", [])}

    def schedule(self):
        for group, items in self.groups.items():
            for index, item in enumerate(items):
                if when := item.get("when"):
                    self.conditions[group, index] = when["nth"]
                elif group == "inputs":
                    self._schedule(group, item, item["startMs"], None)
                elif group == "controls":
                    self._schedule(group, item, item["tMs"], None, index)
        self.engine.replay.on_event = self._watch

    def _watch(self, event):
        # Never append while the origin is being recorded. A zero-delay trigger
        # executes after this device callback, at the same virtual millisecond.
        if event["kind"] == "SEND":
            self.sent[event["traceId"]] = event
        for (group, index), remaining in tuple(self.conditions.items()):
            item = self.groups[group][index]
            if not matches(item["when"], event, self.sent.get(event["traceId"])):
                continue
            if remaining > 1:
                self.conditions[group, index] -= 1
                continue
            del self.conditions[group, index]
            priority = LINK_CHANGE if group in ("controls", "actions") else APPLICATION
            delay = item["tMs" if priority == LINK_CHANGE else "startMs"]
            due = event["tMs"] + delay
            trace = replace(self.engine.replay.control(), parent=event["seq"])
            data = dict(group=group, index=index, dueMs=due)
            # Record the matched event even when the action falls outside the window.
            self.engine.clock.at(event["tMs"], priority, partial(self._trigger, trace, data, item))

    def _trigger(self, trace, data, item):
        cause = self.engine.replay.record("TRIGGER", None, None, data, trace)
        self._schedule(data["group"], item, data["dueMs"], cause.parent, data["index"])

    def _schedule(self, group, item, start, parent, index=None):
        if group == "controls":
            self.engine.clock.at(start, LINK_CHANGE, partial(self._control, index, item, parent))
            return
        if group == "actions":
            self.engine.clock.at(start, LINK_CHANGE, partial(self.engine._change, item, parent))
            return
        send = self._inject if group == "inputs" else self.engine._inject
        for i in range(item["count"]):
            self.engine.clock.at(start + item["intervalMs"] * i, APPLICATION,
                                 partial(send, item, i + 1, parent))

    def _control(self, index, item, parent):
        engine = self.engine
        node, port = item["nodeId"], item.get("portId")
        ctx = engine.contexts[node]
        trace = engine.replay.record("CONTROL", node, port, dict(index=index, command=item),
                                     replace(engine.replay.control(), parent=parent))
        if item["kind"] == "port":
            engine._change(item, trace.parent)
        elif item["kind"] == "direction":
            blocked = engine.links[item["linkId"]].blocked
            (blocked.discard if item["up"] else blocked.add)((node, port))
        elif item["kind"] == "protocol":
            if item["enabled"]:
                ctx.suspended.pop(item["protocol"], None)
            else:
                ctx.suspended[item["protocol"]] = trace.parent
        elif item["kind"] == "arpClear":
            ctx._call(trace, port, engine.stacks[node].clear_arp, port, item.get("targetIp"))

    def _inject(self, item, ordinal, parent):
        node, port, body = item["nodeId"], item["portId"], item["body"]
        meta = dict(inputId=item["id"], ordinal=ordinal)
        origin = Trace(f"input-{item['id']}-{ordinal}", parent)
        trace = self.engine.replay.record("LAB_INPUT", node, port, dict(meta, body=body), origin)
        ctx = self.engine.contexts[node]
        if body["kind"] == "arp":
            # ARP's own request/reply and cache events remain the result.
            ctx._call(trace, port, self.service.inject, ctx, self.engine.stacks[node], port, body)
            return
        self.tasks[trace.key] = meta, body["kind"]
        if body["kind"] == "bits":
            raw = bytes.fromhex(body["payload"])
            if "levels" in body:
                trace = replace(trace, levels=bytes.fromhex(body["levels"]))
                self.engine.send((node, port), raw, trace)
            else:
                ctx._call(trace, port, ctx.send, port, raw)
        else:
            ctx._call(trace, port, self.service.inject, ctx, self.engine.stacks[node], port, body)

    def receive(self, ctx, port, raw):
        """Terminate at the input layer. Bridges still own their normal VLAN/FDB path."""
        entry = self.tasks.get(ctx._active.key)
        if not entry:
            return False
        meta, kind = entry
        if kind == "bits":
            result = dict(medium="bits", payload=raw.hex())
        elif self.types[ctx.node_id] == "switch":
            return False
        else:
            result = self.service.receive(ctx, port, raw)
        if result is not None:
            ctx._active = self.engine.replay.record("LAB_OUTPUT", ctx.node_id, port,
                                                   dict(meta, **result), ctx._active)
        return True

    def neighbor(self, source, target):
        # A static mapping may reach only the source port's broadcast domain.
        # A disconnected cable still has a MAC. The real link reports its loss.
        pending, visited = [source], set()
        while pending:
            end = pending.pop()
            if end in visited or end not in self.engine.cables:
                continue
            visited.add(end)
            node, port = self.peers[end]
            if self.types[node] == "switch":
                pending.extend((node, pid) for pid in self.engine.ports[node] if pid != port)
            elif self.engine.ports[node][port].ip == target:
                return node, port
        return None

    def uses_stack(self, node):
        if self.types[node] == "switch":
            return "bridge" in self.enabled
        return bool(self.enabled & {"ipv4", "arp"})
