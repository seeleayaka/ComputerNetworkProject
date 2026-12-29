"""Exercise the kernel through a registered stack, independent of the LAN probe.

These stacks exchange short test markers. They verify scheduling and recording,
not real Ethernet, PPP, RIP or IP encodings.
"""

import pytest

from netsim.api import Registry
from netsim.report import report
from netsim.runner.engine import simulate
from netsim.runner.programs import load_programs
from netsim.wire import WireError, validate_message


def port(name="p", ip=None, medium="ethernet", mtu=1500):
    return dict(id=name, medium=medium, mtu=mtu, ip=ip, bits=None, mac=None, gateway=None)


def node(name, *ports):
    if not ports:
        return dict(id=name, type="host", x=0, y=0, ports=[port()], bindings={})
    return dict(id=name, type="router", x=0, y=0, ports=list(ports), bindings={"rip": "ripTest"})


def project(nodes=None, links=None, *, count=0):
    nodes = nodes or [node("B"), node("A")]
    links = links or [("A", "p", "B", "p")]
    cables = [
        dict(id=f"L{i}", a=dict(nodeId=a, portId=left), b=dict(nodeId=b, portId=right),
             up=True, rateKbps=1000, delayMs=2)
        for i, (a, left, b, right) in enumerate(links)
    ]
    flows = []
    if count:
        flows.append(dict(id="flow", source="A", target="B", startMs=0, intervalMs=20,
                          count=count, ipBytes=1500, ttl=64, df=False))
    programs = [dict(id="ripTest", slot="rip", name="test", revision=1, source="""
class Program:
    def on_entry(self, ingress, neighbor_ip, entry, current, now_ms):
        return dict(action="install", metric=entry["metric"] + 1, reason="test")
""")]
    return dict(format="python-lab", version=1, settings=dict(warmupMs=0, coldArp=True, periodMs=2000),
                programs=programs, nodes=nodes, links=cables, actions=[], flows=flows)


class Stack:
    def __init__(self, ctx, bindings):
        self.ctx = ctx
        self.bindings = bindings

    def on_start(self): pass
    def on_link(self, port_id, up): pass
    def on_frame(self, port_id, raw): pass
    def on_timer(self, key): pass
    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df): pass


def run(data, factory):
    registry = Registry()
    registry.register("host", factory)
    registry.register("router", factory)
    payload = simulate(data, load_programs(data), registry=registry)
    validate_message(dict(v=1, type="run.completed", runId="test-registry", payload=payload))
    return payload


class Burst(Stack):
    def on_start(self):
        if self.ctx.node_id == "A":
            for _ in range(3):
                self.ctx.send("p", bytes(1000))


def test_queued_frames_may_cross_zero_but_must_keep_fifo_order():
    data = project()
    data["settings"]["warmupMs"] = 3
    result = run(data, Burst)
    tx = [e for e in result["events"] if e["kind"] == "TX"]
    assert [(e["tMs"], e["data"]["queuedMs"]) for e in tx] == [(5, 8), (13, 16)]
    msg = dict(v=1, type="run.completed", runId="burst", payload=result)
    report(msg, project=data)
    tx[0]["data"]["queuedMs"] = 7  # now the third frame would have queued before the second
    with pytest.raises(WireError, match="排队"):
        validate_message(msg)


@pytest.mark.parametrize("fault", [False, True])
def test_hidden_transmission_must_fit_the_actual_project_warmup(fault):
    data = project()
    data["settings"]["warmupMs"] = 3
    if fault:
        data["actions"] = [dict(tMs=2, linkId="L0", up=False)]
    result = run(data, Burst)
    msg = dict(v=1, type="run.completed", runId="warmup", payload=result)
    report(msg, project=data)
    data["settings"]["warmupMs"] = 2
    with pytest.raises(WireError, match="预热"):
        report(msg, project=data)


@pytest.mark.parametrize("warmup", [0, 3])
@pytest.mark.parametrize("mutation", ["down", "receiver", "generation", "flight", "injected"])
def test_drop_explanation_must_match_the_reservation_and_disconnect(warmup, mutation):
    data = project()
    data["settings"]["warmupMs"] = warmup
    data["actions"] = [dict(tMs=t, linkId="L0", up=up) for t, up in [(2, False), (3, True)]]
    result = run(data, Burst)
    queued, flying, later = [e for e in result["events"] if e["kind"] == "WIRE_DROP"]
    assert [e["tMs"] for e in (queued, flying, later)] == [t - warmup for t in (8, 10, 16)]
    assert flying["data"]["reason"] == "link_changed_in_flight"
    assert queued["data"]["reason"] == later["data"]["reason"] == "link_changed_in_queue"
    msg = dict(v=1, type="run.completed", runId="reconnect", payload=result)
    report(msg, project=data)
    if mutation == "down":
        queued["data"]["reason"] = "link_down"
    elif mutation == "receiver":
        queued.update(nodeId="B")
    elif mutation == "generation":
        queued["data"]["epoch"] = 2
    elif mutation == "flight":
        queued["data"]["reason"] = "link_changed_in_flight"
    else:
        flying["data"]["reason"] = "injected"
    with pytest.raises(WireError):
        validate_message(msg)


@pytest.mark.parametrize("reason,kind,code,mtu", [
    ("no_route", 3, 0, None), ("ttl_expired", 11, 0, None), ("df_mtu", 3, 4, 620),
])
def test_loss_path_stops_at_the_router_that_dropped_the_data_before_returning_icmp(reason, kind, code, mtu):
    class FailingRouter(Stack):
        def on_send(self, *args):
            self.ctx.send("p", b"original")

        def on_frame(self, port_id, raw):
            if raw == b"original":
                self.ctx.emit("DROP", dict(reason=reason))
                self.ctx.emit("ICMP", dict(type=kind, code=code, phase="generated", mtu=mtu))
                self.ctx.send(port_id, b"error")
            else:
                self.ctx.emit("ICMP", dict(type=kind, code=code, phase="received", mtu=mtu))

    data = project([node("A"), node("R", port("lan"), port("out")), node("B")],
                   [("A", "p", "R", "lan"), ("R", "out", "B", "p")], count=1)
    result = run(data, FailingRouter)
    packet, = result["metrics"]["packets"]
    assert packet["path"] == ["A", "R"]
    assert packet["status"] == "lost" and packet["reason"] == reason
    dropped, = [e for e in result["events"] if e["kind"] == "DROP"]
    lost = result["events"][-1]
    assert lost["parentSeq"] == dropped["seq"]
    assert dropped["tMs"] == 3 < packet["doneMs"] == lost["tMs"]
    message = dict(v=1, type="run.completed", runId="case", payload=result)
    assert report(message, seq=lost["seq"] - 1)["losses"] == []
    loss, = report(message)["losses"]
    assert loss["traceId"] == packet["traceId"] and loss["doneMs"] == packet["doneMs"]
    assert loss["cause"] == dict(seq=dropped["seq"], tMs=3, kind="DROP", nodeId="R", portId="lan")
    packet["path"].pop()
    with pytest.raises(WireError) as truncated:
        report(message)
    assert truncated.value.path == "/payload/metrics/packets/0/path"
    packet["path"].append("R")
    # A third-party v1 import may omit its optional parent. Never infer one.
    lost["parentSeq"] = None
    assert report(message)["losses"][0]["cause"] is None
    # The ICMP error returns to A, but the original never traveled back.
    packet["path"].append("A")
    with pytest.raises(WireError, match="路径"):
        validate_message(message)


def test_in_flight_loss_does_not_append_the_receiver_to_the_path():
    class Sender(Stack):
        def on_send(self, *args):
            self.ctx.send("p", b"original")

    data = project(count=1)
    data["actions"] = [dict(tMs=2, linkId="L0", up=False)]
    result = run(data, Sender)
    packet, = result["metrics"]["packets"]
    lost = result["events"][-1]
    assert lost["kind"] == "LOST" and lost["nodeId"] == "B"
    assert result["events"][lost["parentSeq"] - 1]["kind"] == "WIRE_DROP"
    assert packet["path"] == ["A"]
    assert packet["reason"] == "link_changed_in_flight"


@pytest.mark.parametrize("reason", ["mac_filter", "duplicate"])
def test_filtered_copy_cannot_force_a_data_path_endpoint(reason):
    class Observer(Stack):
        def on_send(self, *args):
            self.ctx.send("p", b"copy")

        def on_frame(self, port_id, raw):
            self.ctx.emit("DROP", dict(reason=reason))

    data = project([node("A"), node("R", port("lan"), port("out")), node("B")],
                   [("A", "p", "R", "lan"), ("R", "out", "B", "p")], count=1)
    result = run(data, Observer)
    packet, = result["metrics"]["packets"]
    assert result["events"][-1]["nodeId"] == "R"
    assert packet["path"] == ["A"] and packet["reason"] == reason


def test_one_clock_per_node_timer_names_and_arrival_before_timer():
    seen = []

    class Timed(Stack):
        def on_start(self):
            self.ctx.after("tick", 5)
            self.ctx.after("second", 8)
            if self.ctx.node_id == "A":
                self.ctx.after("tick", 13)
                self.ctx.cancel("second")

        def on_timer(self, key):
            seen.append((self.ctx.node_id, key, self.ctx.now_ms))
            if self.ctx.node_id == "B" and key == "tick":
                self.ctx.send("p", b"test")

        def on_frame(self, port_id, raw):
            seen.append((self.ctx.node_id, raw, self.ctx.now_ms))

    result = run(project(), Timed)
    assert seen == [("B", "tick", 5), ("A", b"test", 8), ("B", "second", 8), ("A", "tick", 13)]
    assert [(e["kind"], e["tMs"]) for e in result["events"]] == [("TX", 5), ("RX", 8)]
    assert result["endMs"] == 2500


def test_resume_reverses_waiting_packets_and_restores_control_context():
    class Waiting(Stack):
        def on_start(self):
            if self.ctx.node_id == "A":
                self.pending = []
                self.ctx.after("ready", 50)

        def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
            self.pending.append((self.ctx.capture(), bytes([packet_id])))

        def on_timer(self, key):
            for handle, raw in reversed(self.pending):
                with self.ctx.resume(handle):
                    self.ctx.send("p", raw)
            self.ctx.send("p", b"control")

        def on_frame(self, port_id, raw):
            if raw != b"control":
                self.ctx.emit("DELIVER", dict(dst=self.ctx.ports[port_id].ip, ipBytes=1500))

    result = run(project(count=2), Waiting)
    sends = [e for e in result["events"] if e["kind"] == "SEND"]
    tx = [e for e in result["events"] if e["kind"] == "TX"]
    assert [(e["traceId"], e["parentSeq"]) for e in tx[:2]] == [
        (e["traceId"], e["seq"]) for e in reversed(sends)
    ]
    assert tx[2]["traceId"] not in {e["traceId"] for e in sends}
    assert tx[2]["parentSeq"] is None
    assert result["metrics"]["delivered"] == 2
    first, second = result["metrics"]["packets"]
    assert first["path"] == second["path"] == ["A", "B"]
    assert (first["doneMs"], second["doneMs"]) == (54, 53)


def test_cannot_restore_another_nodes_handle():
    handles = []

    class Foreign(Stack):
        def on_start(self):
            if self.ctx.node_id == "A":
                handles.append(self.ctx.capture())
            else:
                with self.ctx.resume(handles[0]):
                    pytest.fail("foreign trace was accepted")

    with pytest.raises(ValueError, match="其他设备"):
        run(project(), Foreign)


@pytest.mark.parametrize("fields", [
    {"nodeId": "B"}, {"traceId": "forged"}, {"inputs": {"now_ms": 77}}, {"decisionMetric": 1},
    {"patch": [{"path": "/nodes/B/arp", "value": []}]},
])
def test_stack_cannot_forge_event_ownership_or_patch_another_node(fields):
    class Forged(Stack):
        def on_start(self):
            self.ctx.emit("DROP", {"reason": "probe", **fields})

    with pytest.raises(ValueError):
        run(project(), Forged)


def test_negative_link_change_patch_and_frame_crossing_zero():
    data = project()
    data["settings"]["warmupMs"] = 10
    data["links"][0]["up"] = False
    data["actions"] = [dict(linkId="L0", up=True, tMs=t) for t in (-5, -4)]
    arrivals = []
    row = dict(ip="192.168.0.1", mac="02:00:00:00:00:01", portId="p", expiresMs=60_000)

    class Preheated(Stack):
        def on_link(self, port_id, up):
            assert self.ctx.now_ms == -5 and self.ctx.ports[port_id].up == up
            if self.ctx.node_id == "A":
                self.ctx.send(port_id, b"warm")
                self.ctx.after("next", 3)

        def on_timer(self, key):
            self.ctx.send("p", b"crossing")

        def on_frame(self, port_id, raw):
            arrivals.append((raw, self.ctx.now_ms))
            patch = [dict(path="/nodes/B/arp", value=[row])] if raw == b"warm" else []
            self.ctx.emit("ARP", dict(op="reply", targetIp=row["ip"], portId=port_id,
                                      outcome="received", patch=patch))

    result = run(data, Preheated)
    initial = result["initial"]
    assert initial["nodes"]["B"]["arp"] == [row]
    assert initial["links"]["L0"] == {"up": True, "epoch": 1}
    assert all(n["ports"]["p"]["up"] for n in initial["nodes"].values())
    assert arrivals == [(b"warm", -2), (b"crossing", 1)]
    event, = result["events"]
    assert (event["kind"], event["tMs"], event["parentSeq"]) == ("ARP", 1, None)
    assert any("预热" in warning for warning in result["warnings"])


@pytest.mark.parametrize("capture", [False, True])
def test_rip_uses_local_program_version_and_route_cause(capture):
    data = project([
        node("R1", port("s", "10.0.0.1", "ppp")),
        node("R2", port("s", "10.0.0.2", "ppp")),
    ], [("R1", "s", "R2", "s")])
    entry = dict(prefix="192.168.1.0/24", metric=1)
    data["settings"]["captureInputs"] = capture

    class Router(Stack):
        def on_start(self):
            if self.ctx.node_id == "R2":
                self.ctx.emit("RIP_TX", dict(neighborIp="10.0.0.1", payloadHex="02", entries=[entry]))
                self.ctx.send("s", b"\x02")

        def on_frame(self, port_id, raw):
            neighbor = "10.0.0.2"
            decision = self.bindings["rip"].on_entry(port_id, neighbor, entry, None, self.ctx.now_ms)
            prefix = entry["prefix"]
            row = dict(prefix=prefix, advertised=entry["metric"], candidate=decision["metric"],
                       action=decision["action"], reason=decision["reason"])
            self.ctx.emit("RIP_RX", dict(neighborIp=neighbor, payloadHex=raw.hex(), entries=[row]))
            assert "programId" not in row
            route = dict(prefix=prefix, metric=decision["metric"], via=neighbor, portId=port_id,
                         direct=False, updatedMs=self.ctx.now_ms)
            self.ctx.emit("ROUTE", dict(prefix=prefix, before=None, after=route, reason="test",
                                        patch=[dict(path="/nodes/R1/routes", value=[route])]))

    payload = run(data, Router)
    events = payload["events"]
    assert [e["kind"] for e in events] == ["RIP_TX", "TX", "RX", "RIP_RX", "ROUTE"]
    assert [e["parentSeq"] for e in events] == [None, 1, 2, 3, 4]
    received, routed = events[-2:]
    assert received["nodeId"] == "R1"
    assert received["data"]["entries"][0]["programId"] == "ripTest"
    assert routed["data"]["causeSeq"] == received["seq"]
    assert routed["data"]["after"]["metric"] == 2
    row = received["data"]["entries"][0]
    if not capture:
        assert "inputs" not in row and "decisionMetric" not in row
        return
    from netsim.extract import extract
    msg = dict(v=1, type="run.completed", runId="rip", payload=payload)
    with pytest.raises(WireError, match="条目"):
        extract(msg, data, seq=received["seq"])
    case = extract(msg, data, seq=received["seq"], entry=0)
    assert case["inputs"] == dict(ingress="s", neighbor_ip="10.0.0.2", entry=entry,
                                  current=None, now_ms=received["tMs"])
    assert extract(msg, data, seq=received["seq"], entry=0, part="result")["metric"] == 2
    row.update(action="ignore", decisionMetric=None)
    with pytest.raises(WireError, match="多于"):
        extract(msg, data, seq=received["seq"], entry=0)
    row["action"] = "install"
    row["decisionMetric"] = 15
    with pytest.raises(WireError, match="实际安装"):
        extract(msg, data, seq=received["seq"], entry=0, part="experiment")
    # The chosen metric is programmable. It may differ from the candidate
    # provided the same value is applied to the forwarding table.
    routed["data"]["after"]["metric"] = 15
    routed["data"]["patch"][0]["value"] = [dict(routed["data"]["after"], metric=2)]
    with pytest.raises(WireError, match="路由表补丁"):
        extract(msg, data, seq=received["seq"], entry=0)
    routed["data"]["patch"][0]["value"][0]["metric"] = 15
    assert extract(msg, data, seq=received["seq"], entry=0, part="result")["metric"] == 15
    row["inputs"]["entry"]["metric"] += 1
    with pytest.raises(WireError, match="通告条目"):
        validate_message(msg)


def split_project(fragment):
    data = project([
        node("A"), node("R", port("lan", "192.168.1.1"), port("out", "192.168.2.1", mtu=620)),
        node("B"),
    ], [("A", "p", "R", "lan"), ("R", "out", "B", "p")], count=2)
    data["settings"]["dropOnce"] = dict(flowId="flow", ordinal=1, nodeId="R", portId="out",
                                         fragmentIndex=fragment)
    return data


class Fragments(Stack):
    """Use the documented split sizes, with marker bytes identifying each piece."""

    def on_start(self):
        self.received = {}

    def on_send(self, flow_id, ordinal, packet_id, dst_ip, ip_bytes, ttl, df):
        self.ctx.send("p", bytes([packet_id]).ljust(ip_bytes, b"\x00"))

    def on_frame(self, port_id, raw):
        packet_id = raw[0]
        if self.ctx.node_id == "R":
            self.split(packet_id)
            return
        pieces = self.received.setdefault(packet_id, [])
        pieces.append(raw[1])
        if len(pieces) == 1:
            self.ctx.after(f"wait-{packet_id}", 1000)
        if pieces == [1, 2, 3]:
            self.ctx.cancel(f"wait-{packet_id}")
            self.ctx.emit("REASSEMBLED", dict(ident=packet_id, payloadBytes=1480,
                                              ranges=[[0, 600], [600, 1200], [1200, 1480]]))
            self.ctx.emit("DELIVER", dict(dst=self.ctx.ports[port_id].ip, ipBytes=1500))

    def on_timer(self, key):
        self.ctx.emit("DROP", dict(reason="reassembly_timeout"))

    def split(self, packet_id):
        route = dict(prefix="192.168.2.0/24", metric=1, via=None, portId="out",
                     direct=True, updatedMs=0)
        original = dict(hex="00" * 20, src="192.168.1.2", dst="192.168.2.2", ttl=64, protocol=17,
                        ident=packet_id, len=1500, df=False, mf=False, offset=0, checksum=0)
        parts = [dict(original, ttl=63, len=size, offset=offset, mf=offset < 150)
                 for size, offset in [(620, 0), (620, 75), (300, 150)]]
        self.ctx.emit("SPLIT", dict(ingress="lan", egress="out", mtu=620, route=route,
                                    headerIn=original, headersOut=parts))
        self.send_parts(packet_id, parts)

    def send_parts(self, packet_id, parts):
        for index, part in enumerate(parts, 1):
            self.ctx.send("out", bytes([packet_id, index]).ljust(part["len"], b"\x00"))


def test_fragment_observations_use_destination_frames_and_only_visible_receipts():
    from netsim.runner.probe_frames import IPV4, _checksum, datagram, ethernet

    src, dst = "192.168.1.10", "192.168.2.10"

    class EthernetPieces(Fragments):
        def split(self, packet_id):
            raw = datagram(src, dst, packet_id, 1500, 63, False)
            original = dict(hex=raw[:20].hex(), src=src, dst=dst, ttl=63, protocol=17,
                            ident=packet_id, len=1500, df=False, mf=False, offset=0,
                            checksum=int.from_bytes(raw[10:12]))
            parts, frames = [], []
            for size, offset in ((620, 0), (620, 75), (300, 150)):
                start = 20 + 8 * offset
                header = bytearray(raw[:20])
                header[2:4] = size.to_bytes(2)
                header[6:8] = (offset | (0x2000 if offset < 150 else 0)).to_bytes(2)
                header[10:12] = b"\x00\x00"
                header[10:12] = _checksum(header).to_bytes(2)
                parts.append(dict(original, len=size, offset=offset, mf=offset < 150,
                                  hex=header.hex(), checksum=int.from_bytes(header[10:12])))
                payload = bytes(header) + raw[start:start + size - 20]
                frames.append(ethernet("02:00:00:00:00:02", self.ctx.ports["out"].mac, IPV4, payload))
            route = dict(prefix="192.168.2.0/24", metric=1, via=None, portId="out", direct=True, updatedMs=0)
            self.ctx.emit("SPLIT", dict(ingress="lan", egress="out", mtu=620, route=route,
                                        headerIn=original, headersOut=parts))
            # Capture the second and third entries AFTER the first one has
            # triggered a control frame in the same synchronous callback.
            self.pending = []
            for frame in frames:
                self.pending.append((self.ctx.capture(), frame))
                if len(self.pending) == 1:
                    self.ctx.emit("ARP", dict(op="request", targetIp=dst, portId="out", outcome="sent"))
                    self.ctx.send("out", b"query")
                else:
                    self.ctx.emit("ARP", dict(op="lookup", targetIp=dst, portId="out", outcome="waiting"))

        def on_frame(self, port_id, raw):
            if raw == b"query":
                self.ctx.send("p", b"answer")
                return
            if raw == b"answer":
                self.ctx.emit("ARP", dict(op="reply", targetIp=dst, portId="out", outcome="learned"))
                for handle, frame in self.pending:
                    with self.ctx.resume(handle):
                        self.ctx.send("out", frame)
                return
            if self.ctx.node_id == "B":
                ident = int.from_bytes(raw[18:20])
                offset = int.from_bytes(raw[20:22]) & 0x1fff
                raw = bytes([ident, 1 + offset // 75])
            super().on_frame(port_id, raw)

    data = split_project(2)
    data["nodes"][0]["ports"][0]["ip"] = src
    data["nodes"][2]["ports"][0].update(ip=dst, mac="02:00:00:00:00:02")
    result = run(data, EthernetPieces)
    msg = dict(v=1, type="run.completed", runId="fragments", payload=result)
    missing, complete = report(msg, project=data)["fragmentRx"]
    assert missing["unseenRanges"] == [[600, 1200]]
    assert [r["range"] for r in missing["receipts"]] == [[0, 600], [1200, 1480]]
    assert complete["unseenRanges"] == []
    assert [r["offset"] for r in complete["receipts"]] == [0, 75, 150]
    first = missing["receipts"][0]
    assert report(msg, seq=first["txSeq"])["fragmentRx"][0]["unseenRanges"] == [[0, 1480]]
    assert report(msg, seq=first["seq"])["fragmentRx"][0]["unseenRanges"] == [[600, 1480]]
    at_last_rx = report(msg, seq=complete["receipts"][-1]["seq"])
    assert at_last_rx["fragmentRx"][-1]["unseenRanges"] == []
    assert at_last_rx["reassembled"] == []
    joined, = report(msg)["reassembled"]
    assert joined["relatedSeq"] + [joined["parentSeq"]] == [r["seq"] for r in complete["receipts"]]
    data["settings"]["dropOnce"]["fragmentIndex"] = 3
    with pytest.raises(WireError, match="dropOnce"):
        report(msg, project=data)
    entry = result["events"][joined["seq"] - 1]
    # Same node and trace alone cannot turn a previous event into a receipt.
    entry["data"]["relatedSeq"][0] = complete["receipts"][0]["txSeq"]
    with pytest.raises(WireError, match="重组引用"):
        validate_message(msg)


def test_drop_once_charges_queue_and_propagation_before_injection():
    result = run(split_project(2), Fragments)
    tx = [e for e in result["events"] if e["kind"] == "TX" and e["nodeId"] == "R"]
    assert [e["data"]["queuedMs"] for e in tx] == [0, 5, 10] * 2
    marked = tx[1]
    assert marked["data"]["txMs"] == 5
    drop, = [e for e in result["events"] if e["kind"] == "WIRE_DROP"]
    assert drop["data"]["frameId"] == marked["data"]["frameId"]
    assert drop["data"]["reason"] == "injected" and drop["nodeId"] == "B"
    assert drop["tMs"] == marked["data"]["arrivalMs"] == marked["tMs"] + 7
    assert drop["parentSeq"] == marked["seq"]
    at_b = [e for e in result["events"] if e["kind"] == "RX" and e["nodeId"] == "B"]
    assert [e["data"]["frameId"] for e in at_b] == [e["data"]["frameId"] for e in tx if e != marked]
    first, second = result["metrics"]["packets"]
    assert first["status"] == "lost" and first["reason"] == "reassembly_timeout"
    assert first["doneMs"] >= at_b[0]["tMs"] + 1000
    assert second["status"] == "delivered" and second["path"] == ["A", "R", "B"]
    joined, = [e for e in result["events"] if e["kind"] == "REASSEMBLED"]
    receipts = [e["seq"] for e in at_b if e["traceId"] == second["traceId"]]
    assert joined["data"]["relatedSeq"] == receipts[:2]
    assert joined["parentSeq"] == receipts[2]
    assert result["metrics"]["fragments"] == 6
    assert result["warnings"] == []


@pytest.mark.parametrize("index", [0, 1])
def test_fragment_path_cannot_skip_the_splitting_router(index):
    data = split_project(2)
    result = run(data, Fragments)
    msg = dict(v=1, type="run.completed", runId="path", payload=result)
    report(msg, project=data)
    # The first packet times out, the second is reassembled. Both went via R.
    packet = result["metrics"]["packets"][index]
    assert packet["path"] == ["A", "R", "B"]
    packet["path"] = ["A", "B"]
    with pytest.raises(WireError) as failure:
        report(msg, project=data)
    assert failure.value.path == f"/payload/metrics/packets/{index}/path/1"


def test_unmatched_fragment_leaves_traffic_intact_and_warns():
    result = run(split_project(4), Fragments)
    assert result["metrics"]["delivered"] == 2
    assert not any(e["kind"] == "WIRE_DROP" for e in result["events"])
    assert any("dropOnce" in warning for warning in result["warnings"])
    msg = dict(v=1, type="run.completed", runId="unmatched", payload=result)
    assert report(msg, project=split_project(4))["metrics"] == result["metrics"]
    result["warnings"] = []
    with pytest.raises(WireError, match="dropOnce"):
        report(msg, project=split_project(4))


def test_injected_replay_checks_project_flow_ordinal_egress_and_one_based_fragment_index():
    from copy import deepcopy
    from netsim.hardware.observe import inspect_node

    project = split_project(2)
    project["flows"].append(dict(project["flows"][0], id="second", startMs=100))
    msg = dict(v=1, type="run.completed", runId="injected", payload=run(project, Fragments))
    assert report(msg, project=project)["metrics"]["lost"] == 1
    for change in (None, {"ordinal": 2}, {"flowId": "second"}, {"portId": "lan"},
                   {"nodeId": "B", "portId": "p"}, {"fragmentIndex": 1}, {"fragmentIndex": 3}):
        other = deepcopy(project)
        if change:
            other["settings"]["dropOnce"].update(change)
        else:
            del other["settings"]["dropOnce"]
        with pytest.raises(WireError, match="dropOnce"):
            report(msg, project=other, seq=0)
        with pytest.raises(WireError, match="dropOnce"):
            inspect_node(other, "R", msg)


def test_arp_lookup_keeps_split_identity_but_arp_request_is_never_a_fragment():
    class Resolving(Fragments):
        def send_parts(self, packet_id, parts):
            handle = self.ctx.capture()
            self.ctx.emit("ARP", dict(op="request", targetIp="192.168.2.2", portId="out", outcome="sent"))
            self.ctx.send("out", b"arp")
            with self.ctx.resume(handle):
                self.ctx.emit("ARP", dict(op="lookup", targetIp="192.168.2.2", portId="out", outcome="hit"))
                super().send_parts(packet_id, parts)

        def on_frame(self, port_id, raw):
            if raw != b"arp":
                super().on_frame(port_id, raw)

    result = run(split_project(2), Resolving)
    drop, = [e for e in result["events"] if e["kind"] == "WIRE_DROP"]
    sent = result["events"][drop["parentSeq"] - 1]
    assert sent["data"]["frameHex"].startswith("0102")
    assert result["events"][sent["parentSeq"] - 1]["kind"] == "ARP"
    assert result["metrics"]["delivered"] == 1
    msg = dict(v=1, type="run.completed", runId="arp", payload=result)
    assert report(msg, project=split_project(2))["metrics"] == result["metrics"]
    with pytest.raises(WireError, match="dropOnce"):
        report(msg, project=split_project(3))
