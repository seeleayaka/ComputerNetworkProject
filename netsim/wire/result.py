"""Cross-check replay references and original-packet accounting in one pass."""

from collections import Counter
from typing import Literal

from pydantic import Field, NonNegativeInt, PositiveInt

from .common import LIMITS, Id, Model, Text, WireError
from .events import Event, Frame, Initial, LinkChange, Reassembled, RouteChange


class Packet(Model):
    traceId: Text
    flowId: Id
    ordinal: PositiveInt
    sentMs: NonNegativeInt
    doneMs: NonNegativeInt
    status: Literal["delivered", "lost"]
    reason: Text | None
    fragments: NonNegativeInt
    path: list[Id]


class Metrics(Model):
    sent: NonNegativeInt
    delivered: NonNegativeInt
    lost: NonNegativeInt
    pending: int = Field(ge=0, le=0)
    fragments: NonNegativeInt
    packets: list[Packet] = Field(max_length=LIMITS["maxPackets"])


class Completed(Model):
    initial: Initial
    events: list[Event] = Field(max_length=LIMITS["maxEvents"])
    metrics: Metrics
    endMs: int = Field(ge=0, le=120_000)
    build: Text
    warnings: list[str]


def _references(event, initial, path):
    node = initial.nodes.get(event.nodeId)
    if event.nodeId is not None and node is None:
        raise WireError(path + "/nodeId", "事件设备不存在")
    if event.portId is not None and (node is None or event.portId not in node.ports):
        raise WireError(path + "/portId", "事件端口不存在")
    data = event.data
    if isinstance(data, (Frame, LinkChange)) and data.linkId not in initial.links:
        raise WireError(path + "/data/linkId", "事件链路不存在")
    if isinstance(data, Frame):
        for end in (data.from_, data.to):
            peer = initial.nodes.get(end.nodeId)
            if peer is None or end.portId not in peer.ports:
                raise WireError(path + "/data", "帧端点不存在")
    if isinstance(data, RouteChange) and data.causeSeq is not None and data.causeSeq >= event.seq:
        raise WireError(path + "/data/causeSeq", "路由原因须引用更早事件")
    if isinstance(data, Reassembled) and any(seq >= event.seq for seq in data.relatedSeq):
        raise WireError(path + "/data/relatedSeq", "重组须引用更早事件")
    for i, patch in enumerate(data.patch):
        _, group, key, *rest = patch.path.split("/")
        if group == "links":
            exists = key in initial.links
        else:
            target = initial.nodes.get(key)
            exists = target is not None and (rest[0] != "ports" or rest[1] in target.ports)
        if not exists:
            raise WireError(f"{path}/data/patch/{i}/path", "补丁目标不存在")


def _frame(event, frames, path):
    data = event.data
    if event.kind == "TX":
        if data.frameId in frames or len(data.frameHex) != 2 * data.frameBytes:
            raise WireError(path, "帧编号重复或字节数不符")
        if data.arrivalMs < event.tMs + data.txMs + data.delayMs:
            raise WireError(path, "帧到达时刻过早")
        frames[data.frameId] = event
        return
    tx = frames.get(data.frameId)
    # A send on an already disconnected port produces only WIRE_DROP.
    if tx is None:
        if event.kind == "RX" or data.frameId in frames:
            raise WireError(path, "帧未发送或已处理")
    elif tx.traceId != event.traceId or any(
        getattr(tx.data, field) != getattr(data, field)
        for field in ("from_", "to", "medium", "frameBytes", "linkId", "epoch")
    ):
        raise WireError(path, "帧与发送记录不符")
    elif event.kind == "RX" and event.tMs != tx.data.arrivalMs:
        raise WireError(path, "帧到达时刻不符")
    frames[data.frameId] = None


def check_completed(result: Completed):
    sends, terminals, frames = {}, {}, {}
    originals = set()
    fragments = Counter()
    previous = 0
    for i, event in enumerate(result.events):
        path = f"/payload/events/{i}"
        if event.seq != i + 1 or not previous <= event.tMs <= result.endMs:
            raise WireError(path, "事件序号或时刻无效")
        if event.parentSeq is not None and event.parentSeq >= event.seq:
            raise WireError(path + "/parentSeq", "父事件须早于当前事件")
        previous = event.tMs
        _references(event, result.initial, path)
        trace, data = event.traceId, event.data
        if isinstance(data, Frame):
            _frame(event, frames, path)
        elif event.kind == "SEND":
            key = (data.flowId, data.ordinal)
            if trace in sends or key in originals or data.packetId != len(sends) + 1:
                raise WireError(path, "原报标识重复或编号不连续")
            originals.add(key)
            sends[trace] = event
        elif event.kind == "SPLIT":
            if trace not in sends or len(data.headersOut) < 2:
                raise WireError(path, "分片缺少原报或输出片")
            fragments[trace] += len(data.headersOut)
        elif event.kind in ("DELIVER", "LOST"):
            if trace not in sends or trace in terminals:
                raise WireError(path, "原报未发送或已进入终态")
            sent = sends[trace].data
            if event.kind == "DELIVER" and (data.dst, data.ipBytes) != (sent.dst, sent.ipBytes):
                raise WireError(path, "交付目标或长度与原报不符")
            terminals[trace] = event

    metrics = result.metrics
    delivered = sum(e.kind == "DELIVER" for e in terminals.values())
    if not (
        len(sends) == len(terminals) == metrics.sent == len(metrics.packets)
        and metrics.delivered == delivered
        and metrics.lost == len(sends) - delivered
        and metrics.fragments == fragments.total()
    ):
        raise WireError("/payload/metrics", "原报终态或计数与事件不符")
    for i, (send, packet) in enumerate(zip(sends.values(), metrics.packets, strict=True)):
        done = terminals[send.traceId]
        if not (
            packet.traceId == send.traceId
            and packet.flowId == send.data.flowId
            and packet.ordinal == send.data.ordinal
            and packet.sentMs == send.tMs
            and packet.doneMs == done.tMs
            and packet.status == ("delivered" if done.kind == "DELIVER" else "lost")
            and packet.reason == (None if done.kind == "DELIVER" else done.data.reason)
            and packet.fragments == fragments[send.traceId]
            and all(node in result.initial.nodes for node in packet.path)
        ):
            raise WireError(f"/payload/metrics/packets/{i}", "逐包记录与事件不符")
