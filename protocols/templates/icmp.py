"""ICMP errors quote the original IPv4 header and first eight payload bytes."""
from struct import pack


class Program:
    def on_error(self, type, code, mtu, original, now_ms):
        body = pack("!BBHHH", type, code, 0, 0, mtu or 0) + original
        data = body + (b"\0" if len(body) % 2 else b"")
        total = sum(int.from_bytes(data[i:i+2], "big") for i in range(0, len(data), 2))
        while total > 65535:
            total = (total & 65535) + (total >> 16)
        raw = body[:2] + pack("!H", total ^ 65535) + body[4:]
        reason = "TTL 耗尽" if type == 11 else "目的不可达或需要分片"
        return dict(action="send", raw=raw, reason=reason)

    def on_receive(self, type, code, mtu, original, now_ms):
        if (type, code) == (11, 0):
            return dict(action="accept", reason="收到 TTL 超时差错")
        if (type, code) in ((3, 0), (3, 4)):
            return dict(action="accept", reason="收到不可达差错")
        return dict(action="ignore", reason="本实验忽略其他差错")
