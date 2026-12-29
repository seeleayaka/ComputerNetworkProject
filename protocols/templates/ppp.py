"""PPP over a pre-established link. Escape flag and escape octets."""


def fcs(data):
    crc = 0xffff
    for octet in data:
        crc ^= octet
        for bit in range(8):
            crc = (crc >> 1) ^ (0x8408 if crc & 1 else 0)
    return (crc ^ 0xffff).to_bytes(2, "little")


class Program:
    def on_encode(self, payload, now_ms):
        body = bytes.fromhex("ff 03 00 21") + payload
        frame = bytearray([0x7e])
        for octet in body + fcs(body):
            if octet in (0x7e, 0x7d):
                frame.extend([0x7d, octet ^ 0x20])
            else:
                frame.append(octet)
        frame.append(0x7e)
        return dict(action="send", raw=bytes(frame), reason="PPP IPv4")

    def on_decode(self, raw, now_ms):
        if len(raw) < 8 or raw[0] != 0x7e or raw[-1] != 0x7e or 0x7e in raw[1:-1]:
            return dict(action="drop", payload=None, reason="PPP 帧边界错误")
        body = bytearray()
        escaping = False
        for octet in raw[1:-1]:
            if escaping:
                body.append(octet ^ 0x20)
                escaping = False
            elif octet == 0x7d:
                escaping = True
            else:
                body.append(octet)
        if (escaping or len(body) < 6 or body[:4] != bytes.fromhex("ff 03 00 21")
                or fcs(body[:-2]) != body[-2:]):
            return dict(action="drop", payload=None, reason="PPP 首部或 FCS 错误")
        return dict(action="accept", payload=bytes(body[4:-2]), reason="FCS 正确")
