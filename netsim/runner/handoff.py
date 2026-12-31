"""Explicit ideal services. No synthetic wire frames, routes or lower calls."""
from functools import partial

from netsim.core.clock import FRAME
from netsim.wire.extensions import tcp_service_fault


def transfer(ctx, port, service, raw, *, target=None, opened=False):
    """Carry one real message to the next participant on the same clock."""
    engine, trace = ctx._engine, ctx._active
    lab = engine.lab
    source = ctx.node_id, port
    if service == "network":
        peer = (lab.neighbor(source, target) if ctx.ports[port].medium == "ethernet"
                else lab.peers.get(source))
    else:
        a, b = lab.endpoints[trace.key]
        node = a if ctx.node_id == b else b
        peer = node, next(iter(engine.ports[node]))
    if not peer:
        ctx.emit("DROP", dict(reason="neighbor_not_found"))
        return
    node, pid = peer
    fields = dict(service=service, phase="send", raw=raw.hex() or None, peer=dict(nodeId=node, portId=pid))
    if opened:
        fields["opened"] = True
    if target:
        fields["targetIp"] = target
    reason = None
    if service == "network":
        trace, reason = engine._fragment_delivery(source, trace, True)
    cause = engine.replay.record("HANDOFF", ctx.node_id, port, fields, trace)
    # Each fragment is a child of the split, never of a sibling send.
    if ctx._active.split is None:
        ctx._active = cause
    incoming = dict(fields, phase="receive", peer=dict(nodeId=ctx.node_id, portId=port))
    if trace.key in engine.sessions and trace.key not in engine._faults:
        session = engine.sessions[trace.key]
        fault = ctx.traffic.get("fault")
        if fault and tcp_service_fault(fault, session["source"], session["target"], ctx.node_id, service, raw):
            engine._faults.add(trace.key)
            reason = reason or "tcp_" + fault
    if reason:
        incoming.update(phase="drop", reason=reason)
    engine.clock.at(ctx.now_ms + 1, FRAME, partial(_receive, engine, node, pid, incoming, cause, raw))


def _receive(engine, node, port, data, trace, raw):
    incoming = engine.replay.record("HANDOFF", node, port, data, trace)
    if data["phase"] == "drop":
        if data["reason"] == "injected":
            engine._injected = True
        engine.replay.record("DROP", node, port, dict(reason=data["reason"]), incoming)
        return
    ctx = engine.contexts[node]
    remote = data["peer"]
    source_ip = engine.ports[remote["nodeId"]][remote["portId"]].ip
    ctx._call(incoming, port, engine.lab.service.deliver, engine.stacks[node], port, data["service"],
              source_ip, engine.lab.numbers.get(trace.key), raw, data.get("opened", False))
