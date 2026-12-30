"""Pre-established PPP, IPv4 protocol 0021 and reflected FCS-16."""
from binascii import crc_hqx

from .wire import FrameError

PREFIX = bytes.fromhex("ff 03 00 21")
_REFLECT = bytes(int(f"{byte:08b}"[::-1], 2) for byte in range(256))


def fcs(body):
    # crc_hqx shifts MSB first (0x1021). Reflect each octet for PPP (0x8408).
    # The reflected high octet is the low FCS octet transmitted first.
    value = crc_hqx(bytes(body).translate(_REFLECT), 0xffff) ^ 0xffff
    return value.to_bytes(2, "big").translate(_REFLECT)


def encode(packet):
    body = PREFIX + packet
    frame = bytearray([126])
    for byte in body + fcs(body):
        if byte in (125, 126):
            frame.extend((125, byte ^ 32))
        else:
            frame.append(byte)
    frame.append(126)
    return bytes(frame)


def _unescape(data):
    body = bytearray()
    escaped = False
    for byte in data:
        if escaped:
            body.append(byte ^ 32)
            escaped = False
        elif byte == 125:
            escaped = True
        else:
            body.append(byte)
    if escaped:
        raise FrameError("ppp_fcs")
    return body


def decode(raw):
    if len(raw) < 8 or raw[0] != 126 or raw[-1] != 126:
        raise FrameError("ppp_flags")
    body = bytes(raw[1:-1])
    if 126 in body:
        raise FrameError("ppp_flags")
    if 125 in body:
        body = _unescape(body)
    if not body.startswith(PREFIX) or fcs(body[:-2]) != body[-2:]:
        raise FrameError("ppp_fcs")
    return bytes(body[4:-2])
