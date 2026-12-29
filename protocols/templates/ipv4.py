"""Fixed 20 B IPv4 header. Fragment offsets count units of eight bytes."""
from ipaddress import IPv4Address
from struct import pack, unpack


def encode(header, payload, ttl, offset, more):
    flags = (header["df"] << 14) | (more << 13) | offset
    raw = pack("!BBHHHBBH4s4s", 0x45, 0, 20 + len(payload), header["ident"], flags,
               ttl, header["protocol"], 0, IPv4Address(header["src"]).packed,
               IPv4Address(header["dst"]).packed)
    total = sum(unpack("!10H", raw))
    while total > 65535:
        total = (total & 65535) + (total >> 16)
    return raw[:10] + pack("!H", total ^ 65535) + raw[12:] + payload


def output(header, payload, mtu, ttl):
    if ttl <= 0:
        return dict(action="ttl_exceeded", packets=[], reason="TTL 耗尽")
    if len(payload) + 20 <= mtu:
        raw = encode(header, payload, ttl, header["offset"], header["mf"])
        return dict(action="send", packets=[raw], reason="在出口 MTU 内")
    if header["df"]:
        return dict(action="need_fragment", packets=[], reason="超过 MTU 且禁止分片")
    stride = (mtu - 20) // 8 * 8
    packets = []
    for start in range(0, len(payload), stride):
        part = payload[start:start + stride]
        more = header["mf"] or start + len(part) < len(payload)
        packets.append(encode(header, part, ttl, header["offset"] + start // 8, more))
    return dict(action="send", packets=packets, reason="按出口 MTU 以八字节对齐分片")


class Program:
    def on_send(self, header, payload, mtu, now_ms):
        return output(header, payload, mtu, header["ttl"])

    def on_forward(self, ingress, header, payload, route, mtu, now_ms):
        result = output(header, payload, mtu, header["ttl"] - 1)
        if len(result["packets"]) == 1:
            result["reason"] = "TTL 减一"
        return result

    def on_receive(self, header, payload, pieces, now_ms):
        if not header["mf"] and not header["offset"]:
            return dict(action="deliver", payload=payload, reason="完整数据报")
        parts = {part["offset"]: part for part in pieces}
        parts[header["offset"]] = dict(payload=payload, mf=header["mf"])
        data = bytearray()
        finished = False
        for offset, part in sorted(parts.items()):
            if finished or offset * 8 < len(data):
                return dict(action="drop", payload=None, reason="分片区间冲突")
            if offset * 8 != len(data):
                return dict(action="wait", payload=None, reason="还有未覆盖的区间")
            data.extend(part["payload"])
            finished = not part["mf"]
        if not finished:
            return dict(action="wait", payload=None, reason="等待末片")
        return dict(action="deliver", payload=bytes(data), reason="已按偏移收齐全部分片")
