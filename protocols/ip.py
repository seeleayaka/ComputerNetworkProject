"""Fixed-IHL IPv4, forwarding fields, fragmentation and ICMP errors."""
from dataclasses import dataclass, replace
from ipaddress import IPv4Address
from struct import pack, unpack_from

from .wire import _IP, _checksum, FrameError


@dataclass(frozen=True)
class Packet:
    src: str
    dst: str
    ident: int
    ttl: int
    protocol: int
    data: bytes
    df: bool = False
    mf: bool = False
    offset: int = 0
    tos: int = 0

    @classmethod
    def parse(cls, raw):
        if len(raw) < 20:
            raise FrameError("ipv4_length")
        ver, tos, size, ident, flags, ttl, proto, _, src, dst = _IP.unpack_from(raw)
        if ver != 0x45 or not 20 <= size <= len(raw) or not ttl or flags & 0x8000:
            raise FrameError("ipv4_header")
        if _checksum(raw[:20]):
            raise FrameError("ipv4_checksum")
        df, mf, offset = bool(flags & 16384), bool(flags & 8192), flags & 8191
        if ((df and (mf or offset)) or (mf and (size - 20) % 8)
                or (size == 20 and (mf or offset)) or offset * 8 + size > 65535):
            raise FrameError("ipv4_fragment")
        return cls(str(IPv4Address(src)), str(IPv4Address(dst)), ident, ttl, proto,
                   raw[20:size], df, mf, offset, tos)

    def header(self):
        flags = self.df << 14 | self.mf << 13 | self.offset
        raw = _IP.pack(0x45, self.tos, 20 + len(self.data), self.ident, flags, self.ttl,
                       self.protocol, 0, IPv4Address(self.src).packed, IPv4Address(self.dst).packed)
        return raw[:10] + pack("!H", _checksum(raw)) + raw[12:]

    def encode(self):
        return self.header() + self.data

    def fields(self):
        h = self.header()
        return dict(hex=h.hex(), src=self.src, dst=self.dst, ttl=self.ttl,
                    protocol=self.protocol, ident=self.ident, len=len(self.data) + 20,
                    df=self.df, mf=self.mf, offset=self.offset, checksum=int.from_bytes(h[10:12]))

    def fragments(self, mtu):
        if len(self.data) + 20 <= mtu:
            return [self]
        if self.df:
            raise FrameError("df_mtu")
        stride = (mtu - 20) // 8 * 8
        return [replace(self, offset=self.offset + start // 8, data=self.data[start:start + stride],
                        mf=self.mf or start + stride < len(self.data))
                for start in range(0, len(self.data), stride)]

    def icmp(self, src, kind, code, mtu):
        body = pack("!BBHHH", kind, code, 0, 0, mtu or 0) + self.header() + self.data[:8]
        body = body[:2] + pack("!H", _checksum(body)) + body[4:]
        return Packet(src, self.src, self.ident, 64, 1, body)

    def read_error(self):
        if len(self.data) < 28 or _checksum(self.data):
            raise FrameError("icmp_checksum")
        kind, code, _, _, mtu = unpack_from("!BBHHH", self.data)
        # Validate before passing the decoded MTU to a policy or the v1 event schema.
        if mtu and ((kind, code) != (3, 4) or not 68 <= mtu <= 1500):
            raise FrameError("icmp_mtu")
        # The quote contains a fixed header and up to eight bytes, not the full IP payload.
        quote = self.data[8:]
        size = int.from_bytes(quote[2:4], "big")
        if (quote[0] != 0x45 or size < 20 or len(quote) < min(size, 28)
                or _checksum(quote[:20])):
            raise FrameError("icmp_quote")
        return dict(type=kind, code=code, phase="received", mtu=mtu or None)
