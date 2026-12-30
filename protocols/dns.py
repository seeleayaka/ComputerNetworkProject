"""One local IN A question per transaction. No external resolver or cache."""
from dataclasses import dataclass
from ipaddress import IPv4Address
import re
from struct import Struct

from . import services, wire

PORT = 53
_HEADER = Struct("!6H")
_IN_A = bytes.fromhex("0001 0001")
_RECORD = bytes.fromhex("c00c 0001 0001 0000003c 0004")
_LABEL = re.compile("[a-z0-9](?:[a-z0-9-]*[a-z0-9])?")


@dataclass(frozen=True)
class Question:
    name: str
    txid: int

    def __post_init__(self):
        if (type(self.name) is not str or not 1 <= len(self.name) <= 63
                or not all(_LABEL.fullmatch(part) for part in self.name.split("."))):
            raise wire.FrameError("dns_name")
        if type(self.txid) is not int or not 0 <= self.txid <= 65535:
            raise wire.FrameError("dns_txid")

    @property
    def client_port(self):
        return 49152 + self.txid

    def _message(self, flags, count):
        labels = b"".join(bytes([len(part)]) + part.encode("ascii") for part in self.name.split("."))
        return _HEADER.pack(self.txid, flags, 1, count, 0, 0) + labels + b"\0" + _IN_A

    def query(self):
        return self._message(0x0100, 0)

    def answer(self, address):
        if address is None:
            return self._message(0x8183, 0)
        return self._message(0x8180, 1) + _RECORD + IPv4Address(address).packed

    def read_answer(self, raw):
        if raw == self._message(0x8183, 0):
            return None
        # The complete question, transaction, pointer, type, TTL and length must match.
        if raw[:-4] != self._message(0x8180, 1) + _RECORD:
            raise wire.FrameError("dns_response")
        return str(IPv4Address(raw[-4:]))

    def event(self, phase, raw, address=None):
        return dict(phase=phase, name=self.name, txid=self.txid, address=address, raw=raw.hex())


def _send(ctx, port_id, role, callback, inputs, expected):
    def verify(result):
        if result["action"] == "send":
            services.require(result["raw"] == expected, "DNS 消息与事务、问题或应答记录不符")

    choice = services.decide(ctx, "dns", role, callback, port_id=port_id, validate=verify, **inputs)
    if choice is None:
        services.observe(ctx, "dns", role, callback, port_id, inputs,
                         action="send", raw=expected, reason="编码 DNS A 查询" if role == "initiator"
                         else "根据本机记录回答查询")
        return expected
    return choice["raw"] if choice["action"] == "send" else None


def initiate(ctx, port_id, question):
    if not services.enabled(ctx, "dns", "initiator", port_id):
        return None
    inputs = dict(name=question.name, txid=question.txid)
    raw = _send(ctx, port_id, "initiator", "on_query", inputs, question.query())
    if raw is None:
        ctx.emit("DROP", dict(reason="dns_query_drop"))
    else:
        ctx.emit("DNS", question.event("query", raw))
    return raw


def respond(ctx, port_id, question, raw, answer_ip):
    inputs = dict(raw=raw, answer_ip=answer_ip)
    return _send(ctx, port_id, "responder", "on_request", inputs, question.answer(answer_ip))


def complete(ctx, port_id, question, raw, address):
    if not services.enabled(ctx, "dns", "initiator", port_id):
        return
    action = "not_found" if address is None else "accept"

    def verify(result):
        if result["action"] != "ignore":
            services.require((result["action"], result["address"]) == (action, address),
                             "DNS 解析结果与收到的应答不符")

    inputs = dict(raw=raw, name=question.name, txid=question.txid)
    choice = services.decide(ctx, "dns", "initiator", "on_response", port_id=port_id,
                             validate=verify, **inputs)
    if choice is None:
        services.observe(ctx, "dns", "initiator", "on_response", port_id, inputs,
                         action=action, address=address,
                         reason="名称不存在" if address is None else "事务与查询名称匹配")
    elif choice["action"] == "ignore":
        return
    ctx.emit("DNS", question.event("returned", raw, address))
