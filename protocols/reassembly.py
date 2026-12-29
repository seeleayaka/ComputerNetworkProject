"""Destination-only IPv4 reassembly. Half-open byte intervals, one fixed deadline."""
from dataclasses import replace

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

    def receive(self, packet):
        key = f"reasm:{packet.src}:{packet.dst}:{packet.protocol}:{packet.ident}"
        if key in self.closed:
            raise FrameError("duplicate")
        if key not in self.active:
            self.active[key] = Assembly()
            self.ctx.after(key, 1000)
        group = self.active[key]
        try:
            result = group.add(packet)
            if result is None:
                return None
        except FrameError:
            self.close(key)
            raise
        self.close(key)
        self.ctx.emit("REASSEMBLED", dict(ident=result.ident, ranges=group.ranges(),
                                          payloadBytes=len(result.data)))
        return result

    def close(self, key):
        self.ctx.cancel(key)
        self.closed.add(key)
        del self.active[key]
