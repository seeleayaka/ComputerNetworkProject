"""Ethernet, ARP and UDP adapted from lab/core f68dd4b probe_frames.py."""
from binascii import unhexlify
from ipaddress import IPv4Address
from struct import Struct, iter_unpack, pack
from typing import NamedTuple
from zlib import crc32

ARP = 0x0806
IPV4 = 0x0800
BROADCAST = "ff:ff:ff:ff:ff:ff"
_ETH = Struct("!6s6sH")
_ARP = Struct("!HHBBH6s4s6s4s")
_IP = Struct("!BBHHHBBH4s4s")
_UDP = Struct("!HHHH")


class FrameError(ValueError):
    """A malformed or unsupported wire frame. Its reason is safe to log."""


class Ethernet(NamedTuple):
    dst: str
    src: str
    ether_type: int
    payload: bytes


def _mac(address: str) -> bytes:
    return bytes.fromhex(address.replace(":", ""))


def ethernet(dst: str, src: str, ether_type: int, payload: bytes) -> bytes:
    frame = _ETH.pack(_mac(dst), _mac(src), ether_type) + payload.ljust(46, b"\0")
    return frame + pack("<I", crc32(frame))


def read_ethernet(raw: bytes) -> Ethernet:
    if not 64 <= len(raw) <= (1522 if raw[12:14] == b"\x81\x00" else 1518):
        raise FrameError("ethernet_length")
    if crc32(raw[:-4]) != int.from_bytes(raw[-4:], "little"):
        raise FrameError("ethernet_fcs")
    dst, src, ether_type = _ETH.unpack_from(raw)
    if src[0] & 1:
        raise FrameError("ethernet_source")
    return Ethernet(dst.hex(":"), src.hex(":"), ether_type, raw[_ETH.size:-4])


def arp_payload(src: str, ip: str, target_ip: str, reply_to: str | None = None) -> bytes:
    return _ARP.pack(1, IPV4, 6, 4, 2 if reply_to else 1, _mac(src),
                     IPv4Address(ip).packed, _mac(reply_to) if reply_to else bytes(6),
                     IPv4Address(target_ip).packed)


def arp(src: str, ip: str, target_ip: str, reply_to: str | None = None) -> bytes:
    return ethernet(reply_to or BROADCAST, src, ARP, arp_payload(src, ip, target_ip, reply_to))


def read_arp(frame: Ethernet) -> tuple[str, str, str]:
    hw, proto, hlen, plen, op, src, ip, dst, target = _ARP.unpack_from(frame.payload)
    if ((hw, proto, hlen, plen) != (1, IPV4, 6, 4) or op not in (1, 2)
            or src.hex(":") != frame.src or (op == 2 and dst.hex(":") != frame.dst)):
        raise FrameError("arp_header")
    return ("request" if op == 1 else "reply", str(IPv4Address(ip)), str(IPv4Address(target)))


def _checksum(raw: bytes) -> int:
    if len(raw) % 2:
        raw += b"\0"
    total = sum(word for (word,) in iter_unpack("!H", raw))
    while total >> 16:
        total = (total & 0xffff) + (total >> 16)
    return total ^ 0xffff


def application(packet_id: int, size: int) -> bytes:
    # v1 examples inherit the appBytes sequence from src/lan.js at db0efed.
    return pack("!I", packet_id) + bytes((packet_id * 37 + i * 13) % 256 for i in range(4, size))


def _pseudo(src_ip, dst_ip, size):
    return IPv4Address(src_ip).packed + IPv4Address(dst_ip).packed + pack("!BBH", 0, 17, size)


def udp(src_ip, dst_ip, src_port, dst_port, payload):
    size = _UDP.size + len(payload)
    raw = _UDP.pack(src_port, dst_port, size, 0) + payload
    checksum = _checksum(_pseudo(src_ip, dst_ip, size) + raw) or 0xffff
    return _UDP.pack(src_port, dst_port, size, checksum) + payload


def read_udp(src_ip, dst_ip, raw):
    if len(raw) < _UDP.size:
        raise FrameError("udp_header")
    src_port, dst_port, length, check = _UDP.unpack_from(raw)
    if length != len(raw):
        raise FrameError("udp_header")
    if not check or _checksum(_pseudo(src_ip, dst_ip, length) + raw):
        raise FrameError("udp_checksum")
    return src_port, dst_port, raw[_UDP.size:]


def udp_application(ident, size, traffic=None):
    """Return application arguments for the UDP service. RIP supplies its own."""
    if traffic is None:
        return 40000, 9000, application(ident, size)
    if traffic["kind"] != "udp":
        raise FrameError("traffic_kind")
    if "payload" in traffic:
        try:
            payload = unhexlify(traffic["payload"])
        except (TypeError, ValueError) as exc:
            raise FrameError("udp_payload") from exc
        if len(payload) != size:
            raise FrameError("udp_payload")
    else:
        payload = application(ident, size)
    return traffic["srcPort"], traffic["dstPort"], payload


def check_application(ident, src_port, dst_port, payload, *, traffic=None):
    source, target, expected = udp_application(ident, len(payload), traffic)
    if (src_port, dst_port) != (source, target):
        raise FrameError("udp_header")
    if payload != expected:
        raise FrameError("udp_payload")


def datagram(src_ip: str, dst_ip: str, packet_id: int, ip_bytes: int, ttl: int, df: bool,
             *, traffic=None) -> bytes:
    src, dst = IPv4Address(src_ip).packed, IPv4Address(dst_ip).packed
    data = udp(src_ip, dst_ip, *udp_application(packet_id, ip_bytes - 28, traffic))
    header = _IP.pack(0x45, 0, ip_bytes, packet_id, 0x4000 if df else 0, ttl, 17, 0, src, dst)
    return header[:10] + pack("!H", _checksum(header)) + header[12:] + data


def read_datagram(raw: bytes, local_ip: str, *, traffic=None) -> tuple[str, int, int]:
    """Check through the application payload, ignoring Ethernet padding."""
    if len(raw) < _IP.size:
        raise FrameError("ipv4_length")
    version, _, size, ident, flags, ttl, proto, _, src, dst = _IP.unpack_from(raw)
    if version != 0x45 or not 32 <= size <= len(raw) or not ttl:
        raise FrameError("ipv4_header")
    if _checksum(raw[:_IP.size]):
        raise FrameError("ipv4_checksum")
    if dst != IPv4Address(local_ip).packed:
        raise FrameError("ipv4_destination")
    if flags & ~0x4000 or proto != 17:
        raise FrameError("unsupported_ipv4")
    address = str(IPv4Address(src))
    check_application(ident, *read_udp(address, local_ip, raw[_IP.size:size]), traffic=traffic)
    return address, ident, size
