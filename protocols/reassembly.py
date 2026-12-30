"""Destination-only IPv4 reassembly. Half-open byte intervals, one fixed deadline."""
from dataclasses import replace

from . import internet, services
from .wire import FrameError


class Assembly:
    def __init__(self):
        self.parts = {}
        self.end = None

    def ranges(self):
        return [[i, i + len(p.data)] for i, p in sorted(self.parts.items())]

    def add(self, packet):
        start = packet.offset * 8
        stop = start + len(packet.data)
        old = self.parts.get(start)
        if old and old.data == packet.data and old.mf == packet.mf:
            return None
        if any(start < hi and lo < stop for lo, hi in self.ranges()):
            raise FrameError("fragment_overlap")
        if self.end is not None and (not packet.mf or stop >= self.end):
            raise FrameError("fragment_end")
        if not packet.mf:
            if any(hi > stop for _, hi in self.ranges()):
                raise FrameError("fragment_end")
            self.end = stop
        self.parts[start] = packet
        if self.end is None:
            return None
        cursor = 0
        for lo, hi in self.ranges():
            if lo != cursor:
                return None
            cursor = hi
        return replace(self.parts[0], data=b"".join(self.parts[i].data for i in sorted(self.parts)),
                       mf=False)


class Receiver:
    def __init__(self, ctx):
        self.ctx = ctx
        self.active = {}
        self.closed = set()

    def expire(self, key):
        if self.active.pop(key, None):
            self.closed.add(key)
            self.ctx.emit("DROP", dict(reason="reassembly_timeout"))

    def receive(self, packet, port_id=None):
        services.require_receive(self.ctx, "ipv4", port_id)
        if not packet.mf and not packet.offset:
            return internet.receive(self.ctx, port_id, packet, (), packet)
        key = f"reasm:{packet.src}:{packet.dst}:{packet.protocol}:{packet.ident}"
        if key in self.closed:
            raise FrameError("duplicate")
        # Preview insertion without committing it. A user drop cannot leave
        # behind an accepted range or start/reset the assembly timer.
        previous = self.active.get(key)
        group = Assembly()
        if previous is not None:
            group.parts = previous.parts.copy()
            group.end = previous.end
        try:
            complete = group.add(packet)
        except FrameError:
            if previous is not None:
                self.close(key)
            raise
        pieces = previous.parts.values() if previous else ()
        result = internet.receive(self.ctx, port_id, packet, pieces, complete)
        if result is None:
            if previous is None:
                self.ctx.after(key, 1000)
            self.active[key] = group
            return None
        self.close(key)
        self.ctx.emit("REASSEMBLED", dict(ident=result.ident, ranges=group.ranges(),
                                          payloadBytes=len(result.data)))
        return result

    def close(self, key):
        self.ctx.cancel(key)
        self.closed.add(key)
        del self.active[key]
