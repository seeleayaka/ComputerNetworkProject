"""Validate the teaching DNS profile using only the replay and received bytes."""
from ipaddress import IPv4Address
from struct import pack

from .common import WireError
from .evidence import ExchangeState, check_headers, received_body
from .packets import checksum


def _messages(name, txid, answer):
    labels = b"".join(bytes([len(s)]) + s.encode("ascii") for s in name.split("."))
    question = labels + bytes.fromhex("00 0001 0001")
    query = pack("!6H", txid, 0x0100, 1, 0, 0, 0) + question
    if answer is None:
        response = pack("!6H", txid, 0x8183, 1, 0, 0, 0) + question
    else:
        record = pack("!HHHIH", 0xc00c, 1, 1, 60, 4) + IPv4Address(answer).packed
        response = pack("!6H", txid, 0x8180, 1, 1, 0, 0) + question + record
    return query, response


def _local(parent, event):
    return (parent.seq, parent.traceId, parent.tMs, parent.nodeId, parent.portId) == (
        event.parentSeq, event.traceId, event.tMs, event.nodeId, event.portId)


class DnsExchange(ExchangeState):
    """Delivery of the question and arrival of the reply are separate facts."""

    def __init__(self, sent, path):
        super().__init__()
        self.sent = sent
        self.name = sent.data.traffic["name"]
        self.answer = sent.data.traffic["answerIp"]
        self.txid = sent.data.packetId
        self.query, self.response = _messages(self.name, self.txid, self.answer)
        self.response_phase = "reply"
        if sent.data.ipBytes != 28 + len(self.query):
            raise WireError(path, "DNS 原报长度与查询名称不符")

    def _receive(self, event, events, path):
        reply = self.phase == "reply"
        message = self.response if reply else self.query
        from .evidence import _local_rx
        incoming, _ = _local_rx(event, events)
        if incoming and incoming.kind == "HANDOFF" and incoming.data.service == "message":
            if incoming.data.raw != message.hex() or incoming.parentSeq <= self.previous:
                raise WireError(path, "DNS 消息交接内容或来源不符")
            return
        size = 8 + len(message)
        sent = self.sent.data
        raw = received_body(event, events, sent, self, path, protocol=17, size=size)
        src, dst, sport, dport = sent.src, sent.dst, 49152 + self.txid, 53
        if reply:
            src, dst, sport, dport = dst, src, dport, sport
        pseudo = IPv4Address(src).packed + IPv4Address(dst).packed + pack("!HH", 17, size)
        if (raw[:6] != pack("!HHH", sport, dport, size) or raw[6:8] == b"\0\0"
                or checksum(pseudo + raw) or raw[8:] != message):
            raise WireError(path, "DNS 消息与实际接收的 UDP 端口、校验和或内容不符")

    def _call(self, event, events, expected, active, capture, path):
        """Return the first local cause and the outcome of the expected DNS role."""
        if event.parentSeq is None:
            raise WireError(path, "DNS 事件缺少本机来源")
        parent = events[event.parentSeq - 1]
        role = "responder" if expected == "on_request" else "initiator"
        versions = active.get("dns", {})
        if role in versions and versions[role] is None:
            raise WireError(path, "关闭的 DNS 角色不能完成处理")
        if role not in versions and not capture:
            if not _local(parent, event) or parent.kind == "PROTOCOL" and parent.data.protocol == "dns":
                raise WireError(path, "DNS 内置处理来源不符")
            return parent, None
        if (parent.kind != "PROTOCOL" or parent.data.protocol != "dns"
                or parent.data.callback != expected or not _local(parent, event) or not parent.parentSeq):
            raise WireError(path, "DNS 阶段缺少对应协议调用")
        start = events[parent.parentSeq - 1]
        if not _local(start, parent):
            raise WireError(path, "DNS 调用与本机处理时间或端口不一致")
        return start, parent.data.action

    def _decision(self, event, events, path):
        d = event.data
        query, reply = self.query.hex(), self.response.hex()
        if d.callback == "on_query":
            inputs = dict(name=self.name, txid=self.txid)
            output = dict(raw=query if d.action == "send" else None)
            valid = self.phase is None and _local(self.sent, event)
        elif d.callback == "on_request":
            inputs = dict(raw=query, answer_ip=self.answer)
            output = dict(raw=reply if d.action == "send" else None)
            valid = self.phase == "received" and _local(events[self.previous - 1], event)
        else:
            inputs = dict(raw=reply, name=self.name, txid=self.txid)
            output = dict(address=self.answer if d.action == "accept" else None)
            expected = "not_found" if self.answer is None else "accept"
            valid = (self.phase == "reply" and event.nodeId == self.sent.nodeId
                     and d.action in ("ignore", expected))
            if valid:
                self._receive(event, events, path)
        if (not valid or d.outputs != output
                or d.inputs is not None and d.inputs != dict(inputs, now_ms=event.tMs)):
            raise WireError(path, "DNS 调用输入或结果与本次事务不一致")

    def advance(self, event, result, active, terminal, path):
        d, events = event.data, result.events
        if event.kind == "PROTOCOL" and d.protocol == "dns":
            self._decision(event, events, path)
            if d.callback == "on_response" and d.action == "ignore":
                self.phase, self.pending = "client_ignored", None
        elif event.kind in ("FORWARD", "SPLIT"):
            check_headers(event, self.sent.data, self.phase, path, protocol=17)
        elif event.kind == "REASSEMBLED":
            self._receive(event, events, path)
        elif event.kind == "DELIVER":
            prior, action = self._call(event, events, "on_request", active, result.captureBuiltins, path)
            if self.phase != "received" or prior.seq != self.previous:
                raise WireError(path, "DNS 交付缺少对应的本机查询")
            if action == "ignore":
                self.response_phase = "ignored"
        elif event.kind == "DNS":
            self._phase(event, result, active, terminal, path)
        self.track_reply(event, self.sent, events, protocol=17)

    def _phase(self, event, result, active, terminal, path):
        d, events = event.data, result.events
        expected = {None: "query", "query": "received", "received": self.response_phase, "reply": "returned"}
        answering = d.phase in ("reply", "returned")
        if (expected.get(self.phase) != d.phase or not event.nodeId or d.patch
                or d.name != self.name or d.txid != self.txid
                or d.address != (self.answer if answering else None)
                or d.raw != (self.response if answering else self.query).hex()):
            raise WireError(path, "DNS 阶段、事务或应答内容与业务不符")
        if d.phase == "query":
            cause, action = self._call(event, events, "on_query", active, result.captureBuiltins, path)
            if terminal or cause.seq != self.sent.seq or action == "drop":
                raise WireError(path, "DNS 查询没有对应的发起记录")
        elif d.phase == "received":
            if terminal or event.nodeId == self.sent.nodeId:
                raise WireError(path, "DNS 查询应由对端接收")
            self._receive(event, events, path)
            self.peer = event.nodeId
        elif d.phase == "returned":
            _, action = self._call(event, events, "on_response", active, result.captureBuiltins, path)
            if action == "ignore" or event.nodeId != self.sent.nodeId:
                raise WireError(path, "DNS 应答应由原查询端确认")
            self._receive(event, events, path)
            self.pending = None
        elif not terminal or terminal.kind != "DELIVER" or not _local(terminal, event):
            raise WireError(path, "DNS 回应缺少本机交付记录")
        self.phase, self.previous = d.phase, event.seq

    def finish(self, done, path):
        if (self.pending or done.kind == "DELIVER" and (
                self.phase not in ("reply", "ignored", "returned", "client_ignored") or self.peer != done.nodeId)
                or done.kind == "LOST" and self.peer is not None):
            raise WireError(path, "DNS 往返状态与实际交付或接收不符")
