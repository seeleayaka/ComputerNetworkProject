"""Read-only fixed IPv4 and Ethernet facts used by replay and layer adapters."""
from ipaddress import IPv4Address
from struct import iter_unpack, unpack
from zlib import crc32

from .common import WireError


def checksum(raw):
    if len(raw) % 2:
        raw += b"\0"
    total = sum(word for (word,) in iter_unpack("!H", raw))
    while total >> 16:
        total = (total & 0xffff) + (total >> 16)
    return total ^ 0xffff


def header(raw, *, header_only=False):
    if len(raw) < 20 or raw[0] != 0x45 or checksum(raw[:20]):
        raise WireError(None, "IPv4 首部或校验和无效")
    size, ident, flags, ttl, proto, check, src, dst = unpack("!HHHBBH4s4s", raw[2:20])
    offset, mf, df = flags & 8191, bool(flags & 8192), bool(flags & 16384)
    if (not ttl or size < 20 or (not header_only and size > len(raw)) or flags & 0x8000
            or (offset or mf) and (df or size == 20) or mf and (size - 20) % 8
            or offset * 8 + size > 65535):
        raise WireError(None, "IPv4 长度、寿命或分片标志无效")
    return dict(src=str(IPv4Address(src)), dst=str(IPv4Address(dst)), ttl=ttl, protocol=proto,
                ident=ident, len=size, df=df, mf=mf, offset=offset, checksum=check)


def ethernet(rx, events):
    if rx.data.medium != "ethernet" or not rx.parentSeq:
        raise WireError(None, "接收帧缺少以太网发送记录")
    return ethernet_bytes(bytes.fromhex(events[rx.parentSeq - 1].data.frameHex))


def ethernet_bytes(raw):
    limit = 1522 if raw[12:14] == b"\x81\x00" else 1518
    if not 64 <= len(raw) <= limit or crc32(raw[:-4]) != int.from_bytes(raw[-4:], "little"):
        raise WireError(None, "以太帧长度或校验不符")
    return raw[:-4]


def ppp_payload(raw):
    """Check the received bit stream independently of the programmed codec."""
    if len(raw) < 8 or raw[0] != 126 or raw[-1] != 126 or 126 in raw[1:-1]:
        raise WireError(None, "PPP 定界符不符")
    body, escaped, residue = bytearray(), False, 0xffff
    for value in raw[1:-1]:
        if escaped:
            value ^= 32
            escaped = False
        elif value == 125:
            escaped = True
            continue
        body.append(value)
        residue ^= value
        for _ in range(8):
            residue = (residue >> 1) ^ (0x8408 if residue & 1 else 0)
    if escaped or not body.startswith(b"\xff\x03\x00\x21") or residue != 0xf0b8:
        raise WireError(None, "PPP 帧头或校验不符")
    return body[4:-2]
