INTERFACE = {
  "fields": [
    {"key": "text", "name": "发送文本", "type": "text", "initial": "NetLab"},
    {"key": "seq", "name": "序号", "type": "u32", "initial": 0, "access": "output"},
    {"key": "ack", "name": "确认号", "type": "u32", "initial": 0, "access": "output"},
    {"key": "flags", "name": "标志", "type": "text", "initial": "", "access": "output"},
    {"key": "state", "name": "连接状态", "type": "text", "initial": "", "access": "output"},
    {"key": "size", "name": "数据长度", "type": "u16", "initial": 0, "unit": "B", "access": "output"},
    {"key": "checksum", "name": "校验和", "type": "u16", "initial": 0, "access": "output"},
    {"key": "window", "name": "窗口", "type": "u16", "initial": 4096, "unit": "B", "access": "output"},
    {"key": "retry", "name": "重传次数", "type": "u8", "initial": 0, "access": "output"},
    {"key": "src", "name": "源端口", "type": "u16", "initial": 0, "access": "output"},
    {"key": "dst", "name": "目的端口", "type": "u16", "initial": 0, "access": "output"}
  ],
  "signals": [
    {"key": "seq", "name": "序号"},
    {"key": "ack", "name": "确认号"},
    {"key": "window", "name": "接收窗口", "unit": "B"}
  ],
  "ports": [
    {"port": 8080, "name": "TCP"}
  ]
}

"""教学 TCP。固定 20 字节首部，每个方向至多一个未确认段。"""
from ipaddress import IPv4Address
from struct import Struct, pack

FIN, SYN, PSH, ACK = 1, 2, 8, 16
HEADER = Struct("!HHIIBBHHH")
RTO, MAX_RETRIES = 500, 3


def checksum(src, dst, raw):
    pseudo = IPv4Address(src).packed + IPv4Address(dst).packed + pack("!BBH", 0, 6, len(raw))
    data = pseudo + raw + (b"\0" if len(raw) % 2 else b"")
    n = sum(int.from_bytes(data[i:i + 2]) for i in range(0, len(data), 2))
    while n >> 16:
        n = (n & 65535) + (n >> 16)
    return 65535 - n


def describe(raw, state, retry=0):
    src, dst, seq, ack, _, flags, window, check, _ = HEADER.unpack_from(raw)
    labels = [name for bit, name in ((SYN, "SYN"), (FIN, "FIN"), (PSH, "PSH"), (ACK, "ACK"))
              if flags & bit]
    return dict(src=src, dst=dst, seq=seq, ack=ack, flags=" ".join(labels), window=window,
                size=len(raw) - 20, checksum=check, state=state, retry=retry)


def drop(note):
    return [dict(action="drop", note=note)]


def wait(retries=0):
    return dict(action="wait", key="rto", delay=min(RTO * (2 ** retries), 1500), note="等待确认")


class Connection:
    def __init__(self, meta):
        self.local, self.remote = meta["local_ip"], meta["peer_ip"]
        self.src, self.dst = meta["local_port"], meta["peer_port"]
        self.state = "CLOSED" if meta["initiator"] else "LISTEN"
        self.seq = (1000 if meta["initiator"] else 7000) + 100 * meta["packet_id"]
        self.ack, self.pending, self.retry = 0, None, 0
        self.buffer, self.close = b"", False

    def send(self, flags, data=b"", note=""):
        ack = self.ack if flags & ACK else 0
        raw = HEADER.pack(self.src, self.dst, self.seq, ack, 5 << 4, flags, 4096, 0, 0) + data
        check = checksum(self.local, self.remote, raw)
        raw = raw[:16] + pack("!H", check) + raw[18:]
        out = [dict(action="down", raw=raw, fields=describe(raw, self.state), note=note)]
        used = len(data) + int(bool(flags & (SYN | FIN)))
        if used:
            self.seq += used
            self.pending, self.retry = raw, 0
            out.append(wait())
        return out

    def flush(self):
        if self.pending:
            return []
        if self.buffer:
            body, self.buffer = self.buffer, b""
            return self.send(PSH | ACK, body, "发送数据")
        if self.close:
            self.state = "FIN_WAIT_1"
            return self.send(FIN | ACK, note="主动关闭")
        return []

    def request(self, body, meta):
        if len(body) > 1460:
            return drop("教学 TCP 每次最多发送 1460 字节")
        if self.state not in ("CLOSED", "ESTABLISHED") or self.buffer:
            return drop("连接尚未就绪")
        self.buffer = body
        self.close = meta["upper"] is None or meta["close"]
        if self.state == "CLOSED":
            self.state = "SYN_SENT"
            return self.send(SYN, note="请求连接")
        return self.flush() or [dict(action="observe", note="等待上一段被确认")]

    def receive(self, raw, meta):
        if len(raw) < 20:
            return drop("TCP 首部不全")
        src, dst, seq, ack, length, flags, window, check, urgent = HEADER.unpack_from(raw)
        if (src, dst) != (self.dst, self.src) or length != 0x50 or urgent:
            return drop("TCP 端口或首部长度错误")
        if checksum(self.remote, self.local, raw):
            return drop("TCP 校验和错误")
        data = raw[20:]
        if (flags not in (SYN, SYN | ACK, ACK, PSH | ACK, FIN | ACK)
                or (data and flags != PSH | ACK) or (flags == PSH | ACK and not data)):
            return drop("不支持的标志组合")
        info = describe(raw, self.state)
        observe(seq=seq, ack=ack, window=window)
        out = [dict(action="observe", fields=info, note="首部和校验和通过")]
        if flags == SYN:
            if self.state == "SYN_RECEIVED" and seq + 1 == self.ack:
                return out + [dict(action="down", raw=self.pending,
                                   fields=describe(self.pending, self.state), note="重发握手应答")]
            if self.state != "LISTEN" or ack:
                return drop("当前状态不接受 SYN")
            self.state, self.ack = "SYN_RECEIVED", seq + 1
            return out + self.send(SYN | ACK, note="同意连接")
        if flags == SYN | ACK:
            if self.state == "ESTABLISHED" and seq + 1 == self.ack:
                return out + self.send(ACK, note="再次确认握手")
            if self.state != "SYN_SENT" or ack != self.seq:
                return drop("握手确认号不符")
            self.pending, self.ack, self.state = None, seq + 1, "ESTABLISHED"
            out.append(dict(action="cancel", key="rto", note="收到握手应答"))
            return out + self.send(ACK, note="完成握手") + self.flush()
        if self.state in ("LISTEN", "SYN_SENT") or ack > self.seq:
            return drop("确认号超出已发送范围")
        if data or flags & FIN:
            if seq != self.ack:
                return out + self.send(ACK, note="重复或失序，重发累计确认")
        elif seq != self.ack:
            return out + [dict(action="observe", note="忽略过期确认")]
        if self.pending and ack == self.seq:
            self.pending = None
            out.append(dict(action="cancel", key="rto", note="收到确认"))
            if self.state == "SYN_RECEIVED":
                self.state = "ESTABLISHED"
                out.append(dict(action="observe", fields=dict(state=self.state), note="连接已建立"))
                if meta["upper"]:
                    out.append(dict(action="up", opened=True, payload=b"", note="通知上层连接已建立"))
            elif self.state == "FIN_WAIT_1":
                self.state = "FIN_WAIT_2"
                out.append(dict(action="observe", fields=dict(state=self.state), note="等待对端关闭"))
            elif self.state == "LAST_ACK":
                self.state = "CLOSED"
                return out + [dict(action="observe", fields=dict(state=self.state), note="被动关闭完成")]
        if flags & FIN:
            if self.state not in ("FIN_WAIT_2", "ESTABLISHED"):
                return out + drop("关闭顺序错误")
            self.ack += 1
            if self.state == "FIN_WAIT_2":
                self.state = "TIME_WAIT"
                out.extend(self.send(ACK, note="最后确认"))
                return out + [dict(action="wait", key="linger", delay=1000, note="教学等待期")]
            self.state = "CLOSE_WAIT"
            out.extend(self.send(ACK, note="确认关闭请求"))
            self.state = "LAST_ACK"
            return out + self.send(FIN | ACK, note="关闭反向通道")
        if data:
            if self.state != "ESTABLISHED":
                return out + drop("连接未建立")
            self.ack += len(data)
            out.extend(self.send(ACK, note="确认收到数据"))
            out.append(dict(action="up", fields=info, payload=data, note="交给上层"))
        if self.state == "ESTABLISHED":
            out.extend(self.flush())
        return out

    def timeout(self, key):
        if key == "linger":
            self.state = "CLOSED"
            return dict(action="observe", fields=dict(state=self.state), note="主动关闭完成")
        if not self.pending or self.retry == MAX_RETRIES:
            self.state, self.pending = "CLOSED", None
            return dict(action="drop", note="超过重传次数", fields=dict(state=self.state))
        self.retry += 1
        return [dict(action="down", raw=self.pending, fields=describe(self.pending, self.state, self.retry),
                     note="超时重传"), wait(self.retry)]


class Program:
    def __init__(self):
        self.connections = {}

    def connection(self, meta):
        key = meta["packet_id"]
        if key not in self.connections:
            self.connections[key] = Connection(meta)
        return self.connections[key]

    def on_send(self, fields, payload, meta):
        if not meta["upper"] and not payload:
            payload = fields["text"].encode("utf-8")
        return self.connection(meta).request(payload, meta)

    def on_receive(self, raw, meta):
        return self.connection(meta).receive(raw, meta)

    def on_timer(self, key, meta):
        return self.connection(meta).timeout(key)
