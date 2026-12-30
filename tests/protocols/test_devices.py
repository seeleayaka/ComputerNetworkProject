"""Drive the public v1 callbacks without a runner, including slow maintenance timers."""
from types import SimpleNamespace

from netsim.api import Port, Registry
from netsim.api.testing import RecordingContext
from protocols import bridge, ppp, register_devices, rip, wire
from protocols.distance import response, parse_response
from protocols.ip import Packet


def device(name, ports, kind, **bindings):
    registry = Registry()
    register_devices(registry, SimpleNamespace(period_ms=2000, warmup_ms=0, cold_arp=True))
    ctx = RecordingContext(name, ports)
    stack = registry.build(kind, ctx, bindings)
    stack.on_start()
    return ctx, stack


def test_arp_coalescing_and_timeout():
    port = Port("eth0", "ethernet", True, "02:00:00:00:00:01", "192.168.1.1", 24)
    ctx, host = device("H", [port], "host")
    for number in (1, 2):
        ctx.start_trace()
        host.on_send("flow", number, number, "192.168.1.2", 128, 64, False)
    assert len(ctx.sent) == 1
    key, = ctx.timers
    assert ctx.timers[key] == 1500
    ctx.advance_to(1500)
    host.on_timer(key)
    assert [d["reason"] for k, d in ctx.events if k == "DROP"] == ["arp_timeout"] * 2


def test_switch_fcs_link_and_aging(monkeypatch):
    ports = [Port(name, "ethernet", True) for name in ("left", "right")]
    ctx, switch = device("S", ports, "switch", bridge=bridge.Program())
    raw = wire.arp("02:00:00:00:00:01", "192.168.1.1", "192.168.1.2")
    switch.on_frame("left", bytes([raw[0] ^ 1]) + raw[1:])
    assert not ctx.sent and not ctx.timers
    switch.on_frame("left", raw)
    assert ctx.sent == [("right", raw)]
    assert list(ctx.timers.values()) == [300000]
    ctx.set_link("left", False)
    switch.on_link("left", False)
    assert not ctx.timers and ctx.events[-1][1]["patch"][0]["value"] == []
    # The v1 test clock stops at 120 s. The real 300 s request is checked above.
    monkeypatch.setattr("protocols.switch.FDB_AGE_MS", 1000)
    switch.on_frame("right", raw)
    ctx.advance_to(1000)
    switch.on_timer(next(iter(ctx.timers)))
    assert ctx.events[-1][1]["patch"][0]["value"] == []


def test_rip_refresh_timeout_and_reverse():
    port = Port("wan", "ppp", True, ip="10.0.0.1", bits=30, mtu=68)
    ctx, router = device("R", [port], "router", rip=rip.Program())
    prefix = "192.168.10.0/24"
    packet = response("10.0.0.2", [dict(prefix=prefix, metric=2)])
    raw = ppp.encode(packet.encode())
    router.on_frame("wan", raw)
    reply = Packet.parse(ppp.decode(ctx.sent[-1][1]))
    assert parse_response(reply) == [dict(prefix=prefix, metric=16)]
    ctx.advance_to(1000)
    router.on_frame("wan", raw)
    assert ctx.timers["stale:" + prefix] == 13000
    ctx.advance_to(12000)
    router.on_timer("stale:" + prefix)
    assert ctx.events[-1][1]["after"]["metric"] == 3
    ctx.advance_to(13000)
    router.on_timer("stale:" + prefix)
    assert ctx.timers["gc:" + prefix] == 21000
    ctx.advance_to(21000)
    router.on_timer("gc:" + prefix)
    assert ctx.events[-1][1]["after"] is None


def test_rip_batch_by_mtu():
    ports = [Port("wan", "ppp", True, ip="10.0.0.1", bits=30, mtu=68)]
    ports += [Port(f"lan{i}", "ethernet", True, ip=f"192.168.{i}.1", bits=24)
              for i in range(3)]
    ctx, _ = device("R", ports, "router", rip=rip.Program())
    assert len(ctx.sent) == 3
    assert all(len(ppp.decode(raw)) == 52 for _, raw in ctx.sent)
