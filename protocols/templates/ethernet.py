"""Ethernet II. The receive payload includes any padding on the wire."""
from struct import pack, unpack_from
from zlib import crc32


class Program:
    def on_encode(self, src, dst, ether_type, payload, now_ms):
        addresses = bytes.fromhex((dst + src).replace(":", ""))
        body = addresses + pack("!H", ether_type) + payload.ljust(46, b"\0")
        frame = body + pack("<I", crc32(body))
        return dict(action="send", raw=frame, reason="Ethernet II")

    def on_decode(self, raw, now_ms):
        limit = 1522 if raw[12:14] == b"\x81\x00" else 1518
        if (not 64 <= len(raw) <= limit or raw[6] & 1
                or crc32(raw[:-4]) != int.from_bytes(raw[-4:], "little")):
            return dict(action="drop", src=None, dst=None, ether_type=None,
                        payload=None, reason="长度、源地址或 FCS 错误")
        return dict(action="accept", dst=raw[:6].hex(":"), src=raw[6:12].hex(":"),
                    ether_type=unpack_from("!H", raw, 12)[0], payload=raw[14:-4], reason="FCS 正确")
