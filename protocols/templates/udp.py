"""Standard UDP over IPv4. Both application ports and RIP use this service."""
from ipaddress import IPv4Address
from struct import pack, unpack_from


def checksum(src, dst, raw):
    pseudo = IPv4Address(src).packed + IPv4Address(dst).packed + pack("!BBH", 0, 17, len(raw))
    data = pseudo + raw + (b"\0" if len(raw) % 2 else b"")
    total = sum(int.from_bytes(data[i:i+2], "big") for i in range(0, len(data), 2))
    while total > 65535:
        total = (total & 65535) + (total >> 16)
    return total ^ 65535


class Program:
    def on_encode(self, src_ip, dst_ip, src_port, dst_port, payload, now_ms):
        header = pack("!HHHH", src_port, dst_port, len(payload) + 8, 0)
        check = checksum(src_ip, dst_ip, header + payload) or 65535
        raw = header[:6] + pack("!H", check) + payload
        return dict(action="send", raw=raw, reason="UDP 封装")

    def on_decode(self, src_ip, dst_ip, raw, now_ms):
        if 8 <= len(raw) <= 65535:
            sport, dport, size, check = unpack_from("!HHHH", raw)
            if size == len(raw) and check and checksum(src_ip, dst_ip, raw) == 0:
                return dict(action="accept", src_port=sport, dst_port=dport,
                            payload=raw[8:], reason="UDP 校验通过")
        return dict(action="drop", src_port=None, dst_port=None, payload=None,
                    reason="长度或 UDP 校验和错误")
