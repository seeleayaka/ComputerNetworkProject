from math import ceil
from typing import NamedTuple

import pytest

from netsim.core import Clock, Endpoint, Link
from netsim.wire.events import Frame, Transmission, WireDrop

A, B = ("A", "p1"), ("B", "p1")


class Event(NamedTuple):
    ms: int
    kind: str
    end: Endpoint
    data: dict
    parent: object


class Probe:
    """Validate the wire data, returning each record as its causal handle."""

    def __init__(self, **settings):
        self.events = []
        self.received = []
        self.changes = []
        config = dict(clock=Clock(), link_id="L", a=A, b=B, medium="ethernet",
                      rate_kbps=1000, delay_ms=50, up=True) | settings
        self.clock = config["clock"]
        self.link = Link(**config, emit=self.emit, deliver=self.deliver, notify=self.notify)

    def emit(self, kind, end, data, parent):
        {"TX": Transmission, "RX": Frame, "WIRE_DROP": WireDrop}[kind].model_validate(data)
        event = Event(self.clock.now_ms, kind, end, data, parent)
        self.events.append(event)
        return event

    def deliver(self, end, raw, trace):
        self.received.append((self.clock.now_ms, end, raw, trace))

    def notify(self, end, up):
        self.changes.append((self.clock.now_ms, end, up, self.link.epoch))


def test_duplex_fifo_and_causality():
    p = Probe()
    frames = [bytes([i]) * 1000 for i in range(3)]
    trace = object()
    for end, raw in zip((A, A, B), frames, strict=True):
        p.link.send(end, raw, trace)
    assert not p.events and p.link.pending == 3
    p.clock.run(57)
    assert not p.received
    tx1, tx3, tx2 = p.events
    assert len({e.data["frameId"] for e in p.events}) == 3
    for i, tx in enumerate((tx1, tx2, tx3)):
        assert tx.kind == "TX" and tx.parent is trace
        assert tx.data["frameHex"] == frames[i].hex()
        assert tx.data["txMs"] == 8 and tx.data["delayMs"] == 50
        assert tx.ms == tx.data["queuedMs"] == [0, 8, 0][i]
        assert tx.data["arrivalMs"] == [58, 66, 58][i]
    p.clock.run(58)
    assert p.link.pending == 1
    p.clock.run(66)
    assert p.link.pending == 0
    assert [r[:3] for r in p.received] == [(58, B, frames[0]), (58, A, frames[2]), (66, B, frames[1])]
    for (ms, end, raw, rx), tx in zip(p.received, (tx1, tx3, tx2), strict=True):
        assert (rx.ms, rx.kind, rx.end) == (ms, "RX", end)
        assert rx.parent is tx
        assert rx.data == {
            "frameId": tx.data["frameId"], "linkId": "L", "epoch": 0,
            "from": {"nodeId": tx.end[0], "portId": tx.end[1]},
            "to": {"nodeId": end[0], "portId": end[1]},
            "medium": "ethernet", "frameBytes": len(raw),
        }


def test_reconnect_invalidates_old_queue_and_in_flight_frames_in_both_directions():
    p = Probe(a=B, b=A)
    for end in (A, A, B, B):
        p.link.send(end, bytes(1000), "old")
    p.clock.at(2, 0, lambda: p.link.set_up(False))
    p.clock.at(3, 0, lambda: p.link.set_up(True))
    p.clock.at(4, 3, lambda: p.link.send(A, b"x" * 1000, "new"))
    p.clock.at(4, 3, lambda: p.link.send(B, b"y" * 1000, "new"))
    p.clock.run(100)
    assert p.changes == [(2, A, False, 1), (2, B, False, 1), (3, A, True, 2), (3, B, True, 2)]
    assert [r[:3] for r in p.received] == [(62, B, b"x" * 1000), (62, A, b"y" * 1000)]
    assert all(rx.data["epoch"] == 2 for *_, rx in p.received)
    drops = [e for e in p.events if e.kind == "WIRE_DROP"]
    assert [(e.ms, e.data["reason"]) for e in drops] == (
        [(8, "link_changed_in_queue")] * 2 + [(58, "link_changed_in_flight")] * 2
    )
    assert len({e.data["frameId"] for e in drops}) == 4
    assert all(e.data["epoch"] == 0 for e in drops)
    assert all(e.parent == "old" for e in drops[:2])
    assert all(e.parent.kind == "TX" and e.parent.data["frameId"] == e.data["frameId"]
               for e in drops[2:])
    assert p.link.pending == 0


@pytest.mark.parametrize("change_ms", [0, 58])
def test_link_change_beats_dequeue_or_arrival_at_exact_boundary(change_ms):
    p = Probe()
    p.link.send(A, bytes(1000), None)
    if change_ms:
        p.clock.run(1)  # RX already enqueued before the link actions.
    p.clock.at(change_ms, 0, lambda: p.link.set_up(False))
    p.clock.at(change_ms, 0, lambda: p.link.set_up(True))
    p.clock.run(58)
    assert not p.received and p.link.up and p.link.epoch == 2
    assert p.events[-1].kind == "WIRE_DROP" and p.events[-1].ms == change_ms
    assert p.link.pending == 0


def test_down_link_and_repeated_state_does_not_change_epoch():
    p = Probe(up=False)
    p.link.set_up(False)
    p.link.send(A, b"down", "trace")
    assert p.events[0].kind == "WIRE_DROP" and p.events[0].data["reason"] == "link_down"
    assert p.clock.next_ms is None and p.link.pending == 0
    p.link.set_up(True)
    p.link.send(A, b"up", "trace")
    p.clock.at(1, 0, lambda: p.link.set_up(True))
    p.clock.run(51)
    assert p.link.epoch == 1 and p.changes == [(0, A, True, 1), (0, B, True, 1)]
    assert len(p.received) == 1 and p.received[0][2] == b"up"


def test_encoded_ppp_cost_and_injected_drop_after_full_transmission():
    p = Probe(medium="ppp", rate_kbps=256)
    frames = [b"\x7e\x7d\x5e" + bytes(n - 4) + b"\x7e" for n in (633, 632, 310)]
    for i, raw in enumerate(frames):
        p.link.send(A, raw, "split", drop_reason="injected" if i == 1 else None)
    p.clock.run(89)
    assert [(e.ms, e.data["queuedMs"], e.data["txMs"], e.data["frameBytes"])
            for e in p.events if e.kind == "TX"] == [(0, 0, 20, 633), (20, 20, 20, 632), (40, 40, 10, 310)]
    assert len(p.events) == 4 and p.link.pending == 2
    p.clock.run(100)
    drop = p.events[4]
    assert (drop.ms, drop.kind, drop.end, drop.data["reason"]) == (90, "WIRE_DROP", B, "injected")
    assert drop.parent is p.events[1] and drop.data["medium"] == "ppp"
    assert [r[:3] for r in p.received] == [(70, B, frames[0]), (100, B, frames[2])]
    assert p.link.pending == 0


@pytest.mark.parametrize("rate, duration", [(1, 1008), (1000, 2), (100_000, 1)])
def test_rate_rounds_up_and_zero_propagation_still_costs_time(rate, duration):
    p = Probe(rate_kbps=rate, delay_ms=0)
    p.link.send(A, bytes(126), None)
    p.clock.run(duration)
    assert p.received[0][0] == duration


def test_frame_ids_are_unique_across_links_and_repeatable_across_runs():
    def simulate():
        first = Probe()
        other = Probe(clock=first.clock, link_id="L2", a=("A", "p2"), b=("C", "p1"))
        first.link.send(A, b"x", None)
        other.link.send(("A", "p2"), b"x", None)
        first.clock.run(0)
        return [p.events[0].data["frameId"] for p in (first, other)]

    ids = simulate()
    assert len(set(ids)) == 2 and ids == simulate()


def test_invalid_link_inputs_do_not_reserve_the_wire():
    for fields in ({"b": ("A", "p2")}, {"medium": "unknown"}, {"up": 1}, {"rate_kbps": 0},
                   {"rate_kbps": 100_001}, {"rate_kbps": True}, {"delay_ms": -1}, {"delay_ms": 1001}):
        with pytest.raises(ValueError):
            Probe(**fields)
    p = Probe()
    with pytest.raises(TypeError):
        p.link.send(A, bytearray(b"abc"), None)
    with pytest.raises(ValueError):
        p.link.send(("A", "p2"), b"abc", None)
    with pytest.raises(ValueError):
        p.link.send(A, b"", None)
    with pytest.raises(ValueError):
        p.link.set_up(1)
    assert p.clock.next_ms is None and p.link.pending == 0 and not p.events


def test_two_duplex_bursts_match_independent_serialization_sums_after_reconnect():
    rate, delay = 257, 23
    p = Probe(rate_kbps=rate, delay_ms=delay)
    # Each burst arrives at an idle pair of transmitters, all at once. Prefix
    # sums give each frame's start time without consulting the virtual clock.
    frames = {end: [bytes([i % 256]) * (1 + (i * step) % 1500) for i in range(512)]
              for end, step in ((A, 73), (B, 151))}
    cut = sum(ceil(len(raw) * 8 / rate) for raw in frames[A][:211])
    expected, delivered = {}, {}

    def burst(start, epoch):
        for source, target in ((A, B), (B, A)):
            queued = 0
            for i, raw in enumerate(frames[source]):
                key = (epoch, source, i)
                injected = "injected" if i % 17 == 0 else None
                p.link.send(source, raw, key, drop_reason=injected)
                tx = ceil(len(raw) * 8 / rate)
                depart = start + queued
                arrive = depart + tx + delay
                if not epoch and depart >= cut:
                    expected[key] = (None, depart, source, "link_changed_in_queue")
                else:
                    reason = "link_changed_in_flight" if not epoch and arrive >= cut else injected
                    expected[key] = ((depart, queued, tx, arrive), arrive, target, reason)
                    if reason is None:
                        delivered[key] = (arrive, target, raw)
                queued += tx

    burst(0, 0)
    p.clock.at(cut, 0, lambda: p.link.set_up(False))
    p.clock.at(cut + 1, 0, lambda: p.link.set_up(True))
    p.clock.at(cut + 1, 3, lambda: burst(cut + 1, 2))
    for until in (cut - 1, cut, cut + 1, 60_000):
        p.clock.run(until)
        assert p.link.pending == sum(end > until for _, end, _, _ in expected.values())
    assert p.link.pending == 0 and p.clock.next_ms is None
    for event in p.events:
        if event.kind == "TX":
            continue
        tx = event.parent if isinstance(event.parent, Event) else None
        key = tx.parent if tx else event.parent
        stamp = None
        if tx:
            assert tx.kind == "TX" and tx.data["frameId"] == event.data["frameId"]
            stamp = (tx.ms, tx.data["queuedMs"], tx.data["txMs"], tx.data["arrivalMs"])
        assert event.data["epoch"] == key[0]
        assert expected.pop(key) == (stamp, event.ms, event.end, event.data.get("reason"))
    assert not expected
    for ms, target, raw, rx in p.received:
        assert delivered.pop(rx.parent.parent) == (ms, target, raw)
    assert not delivered
