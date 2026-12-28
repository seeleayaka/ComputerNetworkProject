import unittest
from dataclasses import FrozenInstanceError
from unittest.mock import Mock

from netsim.api import BadDecision, DeviceContext, DeviceStack, Port, Registry
from netsim.api.testing import RecordingContext


class ProbeStack:
    """Deterministic callback probe. No protocol implementation is needed for D1."""

    def __init__(self, ctx, bindings):
        self.ctx, self.bindings = ctx, bindings

    def on_start(self):
        self.ctx.after("probe:tick", 10)

    def on_link(self, port_id, up):
        pass

    def on_frame(self, port_id, raw):
        self.ctx.emit("DROP", {"reason": "probe"})

    def on_timer(self, key):
        self.ctx.cancel(key)

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        pass


class DeviceTests(unittest.TestCase):
    def setUp(self):
        self.ports = [Port("p2", "ethernet", True), Port("p1", "ethernet", True)]
        self.ctx = RecordingContext("S1", self.ports, now_ms=-10)
        self.registry = Registry()
        self.registry.register("switch", ProbeStack)
        self.program = Mock()

    def test_port_types_ranges_and_read_only_views(self):
        self.assertIsInstance(self.ctx, DeviceContext)
        self.assertEqual(list(self.ctx.ports), ["p1", "p2"])
        with self.assertRaises(TypeError):
            self.ctx.ports["p1"] = self.ports[0]
        with self.assertRaises(FrozenInstanceError):
            self.ctx.ports["p1"].up = False
        with self.assertRaises(ValueError):
            RecordingContext("S1", self.ports * 2)
        for fields in (
            {"id": "constructor"}, {"medium": "lan"}, {"up": 1}, {"mtu": 67}, {"mtu": 1501},
            {"mac": "ff:ff:ff:ff:ff:ff"}, {"medium": "ppp", "mac": "02:00:00:00:00:01"},
            {"ip": "10.0.0.1", "bits": 33}, {"ip": "10.0.0.1", "bits": True}, {"gateway": "a"},
        ):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                Port(**({"id": "p", "medium": "ethernet", "up": True} | fields))

    def test_arrange_explicit_callbacks_and_read_requests(self):
        stack = self.registry.build("switch", self.ctx, {"bridge": self.program})
        self.assertIsInstance(stack, DeviceStack)
        with self.assertRaises(TypeError):
            stack.bindings["bridge"] = None
        stack.on_start()
        self.assertEqual(self.ctx.timers, {"probe:tick": 0})
        self.ctx.advance_to(0)
        stack.on_timer("probe:tick")
        self.assertEqual(self.ctx.timers, {})
        stack.on_frame("p1", b"probe")
        self.assertEqual(self.ctx.events, [("DROP", {"reason": "probe"})])

    def test_no_unchecked_output_or_stale_ports_via_binding(self):
        bridge = self.registry.build("switch", self.ctx, {"bridge": self.program}).bindings["bridge"]
        self.program.on_frame.return_value = dict(learn=False, outputs=["p2"], reason="probe")
        frame = dict(src="02:00:00:00:00:01", dst="ff:ff:ff:ff:ff:ff", ether_type=2048)
        self.assertEqual(bridge.on_frame("p1", frame, ("p1", "p2"), {}, -10)["outputs"], ["p2"])
        self.assertTrue(self.ctx.set_link("p2", False))
        self.assertFalse(self.ctx.set_link("p2", False))
        with self.assertRaises(ValueError):
            bridge.on_frame("p1", frame, ("p1", "p2"), {}, -10)
        with self.assertRaises(BadDecision):
            bridge.on_frame("p1", frame, ("p1",), {}, -10)

    def test_rip_only_on_local_online_ppp(self):
        self.registry.register("router", ProbeStack)
        ctx = RecordingContext("R1", [Port("lan", "ethernet", True), Port("wan", "ppp", True)])
        rip = self.registry.build("router", ctx, {"rip": self.program}).bindings["rip"]
        self.program.on_entry.return_value = dict(action="ignore", metric=None, reason="probe")
        args = ("10.0.12.2", dict(prefix="192.168.20.0/24", metric=2), None, 0)
        self.assertEqual(rip.on_entry("wan", *args)["action"], "ignore")
        ctx.set_link("wan", False)
        for port in ("lan", "wan", "unknown"):
            with self.subTest(port=port), self.assertRaises(ValueError):
                rip.on_entry(port, *args)
        self.program.on_entry.assert_called_once()

    def test_reject_bad_factory_slots_and_callback_signatures(self):
        with self.assertRaises(ValueError):
            self.registry.register("switch", ProbeStack)
        with self.assertRaises(TypeError):
            self.registry.register("host", lambda ctx: None)
        with self.assertRaises(ValueError):
            self.registry.build("switch", self.ctx, {"rip": self.program})
        with self.assertRaises(TypeError):
            self.registry.build("switch", self.ctx, {"bridge": object()})
        self.registry.register("host", lambda ctx, bindings: object())
        with self.assertRaisesRegex(TypeError, "on_start"):
            self.registry.build("host", RecordingContext("H", self.ports[:1]), {})
        with self.assertRaises(ValueError):
            Registry().build("switch", self.ctx, {"bridge": self.program})

    def test_local_send_down_link_and_named_timer(self):
        self.ctx.send("p1", b"a")
        self.ctx.set_link("p1", False)
        self.ctx.send("p1", b"b")
        self.assertEqual(self.ctx.sent, [("p1", b"a")])
        self.assertEqual(self.ctx.wire_drops, [("p1", b"b", "link_down")])
        with self.assertRaises(ValueError):
            self.ctx.send("p0", b"")
        with self.assertRaises(TypeError):
            self.ctx.send("p2", bytearray(b"mutable"))
        for delay in (False, 0, -1, 1.5):
            with self.subTest(delay=delay), self.assertRaises(ValueError):
                self.ctx.after("t", delay)
        self.ctx.after("t", 5)
        self.ctx.after("t", 15)
        self.assertEqual(self.ctx.timers, {"t": 5})
        with self.assertRaises(ValueError):
            self.ctx.advance_to(-11)

    def test_causal_scope_restored_on_exception(self):
        saved = self.ctx.capture()
        self.ctx.start_trace()
        active = self.ctx.capture()
        with self.assertRaises(RuntimeError), self.ctx.resume(saved):
            self.assertIs(saved, self.ctx.capture())
            raise RuntimeError
        self.assertIs(active, self.ctx.capture())
        other = RecordingContext("S2", self.ports)
        with self.assertRaises(ValueError), other.resume(saved):
            self.fail("accepted another device's handle")

    def test_record_json_copy_and_reject_spoofing(self):
        patch = {"path": "/nodes/S1/fdb", "value": []}
        self.ctx.emit("DROP", {"reason": "probe", "patch": [patch]})
        patch["value"].append({"extra": 1})
        self.assertEqual(self.ctx.events[0][1]["patch"][0]["value"], [])
        for kind, data in (
            ("TX", {}), ("DROP", {"nodeId": "S2"}), ("DROP", {"seq": 99}),
            ("SWITCH", {"programId": "other"}), ("RIP_RX", {"entries": [{"programId": "other"}]}),
            ("SWITCH", {"ingress": "p1", "outputs": ["foreign"]}), ("ARP", {"portId": "foreign"}),
            ("DROP", {"patch": [dict(patch, path="/nodes/S2/fdb")]}),
            ("DROP", {"patch": [dict(patch, path="/nodes/S1/ports")]}),
        ):
            with self.subTest(kind=kind, data=data), self.assertRaises(ValueError):
                self.ctx.emit(kind, data)
        self.assertEqual(len(self.ctx.events), 1)
