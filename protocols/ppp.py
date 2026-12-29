"""Pre-established PPP, IPv4 protocol 0021 and reflected FCS-16."""
from .wire import FrameError

PREFIX = bytes.fromhex("ff 03 00 21")


def fcs(body):
    value = 0xffff
    for byte in body:
        value ^= byte
        for _ in range(8):
            value = (value >> 1) ^ (0x8408 if value & 1 else 0)
    return (value ^ 0xffff).to_bytes(2, "little")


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


def decode(raw):
    if len(raw) < 8 or raw[0] != 126 or raw[-1] != 126:
        raise FrameError("ppp_flags")
    body = bytearray()
    escaped = False
    for byte in raw[1:-1]:
        if byte == 126:
            raise FrameError("ppp_flags")
        if escaped:
            body.append(byte ^ 32)
            escaped = False
        elif byte == 125:
            escaped = True
        else:
            body.append(byte)
    if escaped or not body.startswith(PREFIX) or fcs(body[:-2]) != body[-2:]:
        raise FrameError("ppp_fcs")
    return bytes(body[4:-2])
