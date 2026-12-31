"""One virtual clock, one registry, and one replay for an assembled project."""
from collections import Counter
from copy import deepcopy
from dataclasses import replace
from functools import partial
from types import MappingProxyType

from netsim.api import Registry
from netsim.core import Clock, Link
from netsim.core.clock import APPLICATION, FRAME, LINK_CHANGE, MAX_TIME_MS
from netsim.core.plan import Carrier, UNMATCHED_DROP, observation_ms, transmissions
from netsim.core.topology import assemble
from netsim.wire import WireError
from netsim.wire.calls import input_digest, source_digests
from netsim.wire.extensions import tcp_fault
from netsim.wire.library import device_roles, roles_of

from .context import Context
from .lab import Lab
from .replay import Replay, Trace
from .roles import require_support

BUILD = "d2-lan-probe"
PROBE_WARNING = "A 组联调版仅运行同网段以太网实验，正式路由协议栈尚未接入"


def _endpoint(item):
    return item["nodeId"], item["portId"]


def prepare(project):
    ports, warnings = assemble(project)
    for i, node in enumerate(project["nodes"]):
        if node["type"] == "router":
            raise WireError(f"/nodes/{i}/type", "同网段联调版暂不执行路由器，请接入协议栈",
                            nodeId=node["id"])
    warnings.append(PROBE_WARNING)
    return ports, warnings


def simulate(project: dict, bindings: dict, *, registry: Registry | None = None) -> dict:
    """The worker supplies instantiated local programs. Tests may inject stacks."""
    if registry is None:
        from .probe import probe_registry
        ports, warnings = prepare(project)
        registry, build = probe_registry(), BUILD
    else:
        ports, warnings = assemble(project)
        build = "v1-device-registry"
    require_support(project, registry)
    for i, flow in enumerate(project["flows"]):
        traffic = flow.get("traffic")
        if traffic and not registry.supports_traffic(traffic["kind"]):
            raise WireError(f"/flows/{i}/traffic", "当前协议栈尚未接入所选业务，请更新本机协议包")
    if project.get("lab") and getattr(registry, "native", None) is None:
        raise WireError("/lab", "当前协议栈未提供本层输入服务")
    engine = _Engine(project, ports)
    if project.get("lab"):
        engine.lab = Lab(engine, project, registry.native)
    for node in sorted(project["nodes"], key=lambda n: n["id"]):
        key = node["id"]
        ctx = engine.contexts[key]
        ctx.attach_programs(bindings[key])
        options = {"observe": ctx.observe_binding} if ctx.capture_inputs else {}
        if ctx.disabled_slot:
            options["disabled_slot"] = ctx.disabled_slot
        engine.stacks[key] = registry.build(node["type"], ctx, bindings[key], **options)
    result = engine.run(project, build, warnings)
    return with_inputs(project, result)


def with_inputs(project, result):
    """Attach the same frozen provenance to complete and interrupted rounds."""
    if project.get("lab"):
        result["lab"] = deepcopy(project["lab"])
    result["inputDigest"] = input_digest(project)
    if project["settings"].get("captureInputs"):
        result["sourceDigests"] = source_digests(project)
    if project["settings"].get("captureBuiltins"):
        result["captureBuiltins"] = True
    if local := device_roles(project):
        result["deviceRoles"] = local
    if selected := roles_of(project):
        # A policy may run only during warm-up. Keep its version even if no
        # visible event after time zero invokes it again.
        result["protocolRoles"] = deepcopy(selected)
    return result


class _Engine:
    def __init__(self, project, ports):
        self.clock = Clock(-project["settings"]["warmupMs"])
        self.replay = Replay(self.clock, project, ports)
        self.lab = None
        self.ports = ports
        self.stacks = {}
        self._started = False
        self.traffic = {}
        self.sessions = {}
        self._faults = set()
        self.contexts = {n["id"]: Context(self, n, ports[n["id"]], project)
                         for n in sorted(project["nodes"], key=lambda n: n["id"])}
        self.links, self.ends, self.cables = {}, {}, {}
        self.carrier = Carrier(project)
        self._drop = project["settings"].get("dropOnce")
        self._marked = self._injected = False
        self._copies = 0
        self._fragments = Counter()
        for spec in sorted(project["links"], key=lambda item: item["id"]):
            key = spec["id"]
            a, b = _endpoint(spec["a"]), _endpoint(spec["b"])
            self.ends[key] = (a, b)
            self.links[key] = self.cables[a] = self.cables[b] = Link(
                self.clock, key, a, b, medium=ports[a[0]][a[1]].medium,
                rate_kbps=spec["rateKbps"], delay_ms=spec["delayMs"], up=spec["up"],
                emit=self._wire, deliver=self._deliver, notify=self._notify,
            )

    def _wire(self, kind, endpoint, data, trace):
        # Enqueue during preheat, TX after zero. Keep the original samples
        # without fabricating a visible encode call or changing its timestamp.
        if (kind == "TX" and 0 <= self.clock.now_ms < data["queuedMs"]
                and trace.levels is not None and trace.parent is None):
            data["preheatLevels"] = trace.levels.hex()
        if kind != "TX" and trace.key in self.replay.packets:
            self._copies -= 1
        if kind == "WIRE_DROP" and data["reason"] == "injected":
            self._injected = True
        return self.replay.record(kind, *endpoint, data, trace)

    def _deliver(self, endpoint, raw, trace):
        node, port = endpoint
        ctx = self.contexts[node]
        ctx._call(trace, port, ctx.receive, port, raw)

    def _notify(self, endpoint, up):
        node, port = endpoint
        if not self._started or self.lab and not self.lab.uses_stack(node):
            return
        self.contexts[node]._call(self._change_trace, port, self.stacks[node].on_link, port, up)

    def _change(self, item, parent=None):
        key, up = self.carrier.apply(item)
        link = self.links[key]
        if link.up == up:
            return
        epoch = link.epoch + 1
        patch = [{"path": f"/links/{key}/up", "value": up},
                 {"path": f"/links/{key}/epoch", "value": epoch}]
        for node, port in self.ends[key]:
            self.ports[node][port] = replace(self.ports[node][port], up=up)
            patch.append({"path": f"/nodes/{node}/ports/{port}/up", "value": up})
        data = dict(linkId=key, up=up, epoch=epoch, patch=patch)
        self._change_trace = self.replay.record("LINK", None, None, data,
                                                replace(self.replay.control(), parent=parent))
        link.set_up(up)

    def _fragment_delivery(self, endpoint, trace, up):
        """Match a real IPv4 split once, on either physical or transparent egress."""
        if trace.key not in self.replay.packets:
            return trace, None
        reason = None
        packet = self.replay.packets[trace.key]
        # ARP lookup/resume may change the direct parent of each fragment.
        # The split identity only follows its own egress data frames.
        split = self.replay.events[trace.split - 1] if trace.split is not None else None
        if split and endpoint == (split["nodeId"], split["data"]["egress"]):
            self._fragments[trace.split] += 1
            index = self._fragments[trace.split]
            trace = replace(trace, first=trace.first and index == 1, split=None)
            if not self._marked and up and self._drop == {
                "nodeId": endpoint[0], "portId": endpoint[1], "fragmentIndex": index,
                "flowId": packet["flowId"], "ordinal": packet["ordinal"],
            } and index <= len(split["data"]["headersOut"]):
                self._marked = True
                reason = "injected"
        return trace, reason

    def send(self, endpoint, raw, trace):
        link = self.cables.get(endpoint)
        if link is None:
            # No linkId or peer exists for an uncabled port in v1.
            self.replay.record("DROP", *endpoint, {"reason": "unconnected_port"}, trace)
            return
        trace, reason = self._fragment_delivery(endpoint, trace, link.up)
        if trace.key in self.replay.packets:
            self._copies += 1
            if link.up and trace.key in self.sessions and trace.key not in self._faults:
                session = self.sessions[trace.key]
                fault = self.traffic[trace.key].get("fault")
                if fault and tcp_fault(fault, session["source"], session["target"], endpoint[0], raw):
                    self._faults.add(trace.key)
                    # One wire frame can be selected by both a fragment rule
                    # and TCP. Consume both once, never drop the retry as well.
                    reason = reason or "tcp_" + fault
        link.send(endpoint, raw, trace, drop_reason=reason)

    def _inject(self, flow, ordinal, parent=None):
        src = flow["source"]
        origin, destination = self.ports[src], self.ports[flow["target"]]
        source = origin[flow.get("sourcePortId") or next(iter(origin))]
        target = destination[flow.get("targetPortId") or next(iter(destination))]
        for node, port in ((src, source), (flow["target"], target)):
            if port.ip is None:
                data = dict(flowId=flow["id"], ordinal=ordinal, reason="missing_ipv4")
                self.replay.record("BLOCKED", node, port.id, data,
                                   Trace(f"blocked-{flow['id']}-{ordinal}", parent))
                return
        number = len(self.replay.packets) + 1
        data = dict(flowId=flow["id"], ordinal=ordinal, packetId=number,
                    src=source.ip, dst=target.ip, ipBytes=flow["ipBytes"], ttl=flow["ttl"], df=flow["df"])
        if traffic := flow.get("traffic"):
            data["traffic"] = dict(traffic)
        if flow.get("dstMac"):
            data["dstMac"] = flow["dstMac"]
        trace = self.replay.record("SEND", src, source.id, data, Trace(f"packet-{number}", parent))
        if self.lab:
            self.lab.endpoints[trace.key] = ((src, source.id), (flow["target"], target.id))
            self.lab.numbers[trace.key] = number
        if traffic:
            self.traffic[trace.key] = MappingProxyType(dict(traffic))
            if traffic["kind"] == "extension":
                self.sessions[trace.key] = dict(packet_id=number, ordinal=ordinal, flow_id=flow["id"],
                    source=src, target=flow["target"], src=source.ip, dst=target.ip,
                    src_mac=source.mac, dst_mac=target.mac, ttl=flow["ttl"], df=flow["df"])
        ctx = self.contexts[src]
        ctx.input_port, ctx.destination_mac = source.id, flow.get("dstMac")
        try:
            ctx._call(trace, source.id, self.stacks[src].on_send, flow["id"], ordinal,
                      number, target.ip, flow["ipBytes"], flow["ttl"], flow["df"])
        finally:
            ctx.input_port = ctx.destination_mac = None

    def _start(self):
        self._started = True
        for key, stack in self.stacks.items():
            if self.lab and not self.lab.uses_stack(key):
                continue
            self.contexts[key]._call(self.replay.control(), None, stack.on_start)

    def run(self, project, build, warnings):
        for item in project["actions"]:
            if not item.get("when"):
                self.clock.at(item["tMs"], LINK_CHANGE, partial(self._change, item))
        for when, flow, ordinal in transmissions(project):
            self.clock.at(when, APPLICATION, partial(self._inject, flow, ordinal))
        if self.lab:
            self.lab.schedule()
        # A cold start observes administrative changes at zero before advertising.
        runtime = project.get("runtime")
        if self.clock.now_ms == 0 and runtime is not None and (
                runtime.get("addressing", "explicit") == "explicit" or runtime.get("controls")):
            self.clock.at(0, FRAME, self._start)
        else:
            self._start()
        self.clock.run(observation_ms(project))
        # Periodic control traffic and aging timers must not extend the horizon.
        while not self.lab and (self._copies or any(ctx._waiting() for ctx in self.contexts.values())):
            when = self.clock.next_ms
            if when is None or when > MAX_TIME_MS:
                raise WireError(None, "到达虚拟时间上限仍有待处理业务", "LIMIT")
            self.clock.run(when)
        if self._drop and not self._injected:
            warnings.append(UNMATCHED_DROP)
        return self.replay.finish(build, warnings)
