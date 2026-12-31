"""Cross-check replay references and original-packet accounting in one pass."""

from collections import Counter
from itertools import pairwise
from typing import Annotated, Literal

from pydantic import Field, NonNegativeInt, PositiveInt

from .calls import check_record
from .control_history import ControlHistory
from .dns import DnsExchange
from .evidence import (ExchangeState, RouteHistory, check_arp_input, check_arp_send, check_echo, check_echo_body,
                       check_headers, check_routes, check_split)
from .common import LIMITS, Id, Model, Text, WireError
from .events import Event, Frame, Initial, LinkChange, ProtocolDecision, Reassembled, RouteChange
from .library import DeviceRoles, Roles, check_arp_roles, overlay_roles
from .lab import LabPlan
from .lab_evidence import LabEvidence
from .line import check_line_call, check_line_frame
from .services import check_disabled_drop, check_service_call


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


class Playback(Model):
    lab: LabPlan | None = None
    initial: Initial
    inputDigest: Annotated[str, Field(pattern="^[0-9a-f]{64}$")] | None = None
    protocolRoles: Roles = Field(default_factory=dict)
    deviceRoles: dict[Id, DeviceRoles] = Field(default_factory=dict)
    captureBuiltins: bool = False
    sourceDigests: dict[Id, Annotated[str, Field(pattern="^[0-9a-f]{64}$")]] | None = None
    events: list[Event] = Field(max_length=LIMITS["maxEvents"])
    endMs: int = Field(ge=0, le=120_000)
    build: Text
    warnings: list[str]


class Completed(Playback):
    metrics: Metrics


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
        if event.kind != "LINK" and (group != "nodes" or key != event.nodeId or rest[0] == "ports"):
            raise WireError(f"{path}/data/patch/{i}/path", "协议事件只能替换本机协议表")


class _Transport:
    """Check the visible wire history, without reconstructing protocol decisions."""

    def __init__(self, initial):
        self.initial = initial
        self.states = {key: (link.up, link.epoch) for key, link in initial.links.items()}
        self.cables = {}
        self.occupied = {}
        self.frames = {}
        self.changed_at = {}
        self.reservations = {}

    def _cable(self, key, ends, path):
        if len(ends) != 2 or len({node for node, _ in ends}) != 2:
            raise WireError(path, "链路须恰好连接两个不同设备")
        if self.cables.setdefault(key, ends) != ends:
            raise WireError(path, "同一链路的两个端点不得改变")
        for end in ends:
            if self.occupied.setdefault(end, key) != key:
                raise WireError(path, "端口被多条链路占用")
            node, port = end
            if self.initial.nodes[node].ports[port].up != self.initial.links[key].up:
                raise WireError(path, "链路初态与端口不一致")

    def change(self, event, path):
        data = event.data
        key = data.linkId
        up, epoch = self.states[key]
        if data.epoch != epoch + 1 or data.up == up:
            raise WireError(path, "通断变化或链路代际无效")
        patch = {item.path: item.value for item in data.patch}
        if (len(data.patch) != 4 or len(patch) != 4
                or patch.pop(f"/links/{key}/up", None) is not data.up
                or patch.pop(f"/links/{key}/epoch", None) != data.epoch):
            raise WireError(path, "LINK 应同时记录通断、代际和两端端口")
        ends = set()
        for pointer, value in patch.items():
            parts = pointer.split("/")
            if len(parts) != 6 or parts[3] != "ports" or value is not data.up:
                raise WireError(path, "LINK 端口补丁与通断不一致")
            ends.add((parts[2], parts[4]))
        self._cable(key, ends, path)
        self.states[key] = data.up, data.epoch
        self.changed_at[key] = event.tMs

    def _reserve(self, event, source, parent_ms, path):
        data = event.data
        ready = event.tMs - data.queuedMs
        changed = self.changed_at.get(data.linkId)
        if ((parent_ms is not None and ready < parent_ms)
                or (changed is not None and ready < changed)):
            raise WireError(path, "帧排队早于父事件或当前链路代际")
        direction = data.linkId, data.epoch, source
        previous = self.reservations.get(direction)
        if previous is not None:
            last_ready, free = previous
            if free > event.tMs:
                raise WireError(path, "同一发送口的串行化时间重叠")
            if ready < last_ready or max(ready, free) != event.tMs:
                raise WireError(path, "发送口排队顺序或等待时间不符")
        elif changed is not None and data.queuedMs:
            # Only the initial generation may still be busy with an invisible
            # transmission from before t=0. A reconnect clears both queues.
            raise WireError(path, "重连后首帧不能继承旧代际的排队时间")
        self.reservations[direction] = ready, event.tMs + data.txMs

    def frame(self, event, path, parent_ms):
        data = event.data
        source = (data.from_.nodeId, data.from_.portId)
        target = (data.to.nodeId, data.to.portId)
        self._cable(data.linkId, {source, target}, path)
        if any(self.initial.nodes[n].ports[p].medium != data.medium for n, p in (source, target)):
            raise WireError(path, "线上介质与端口不一致")
        actor = (event.nodeId, event.portId)
        up, epoch = self.states[data.linkId]
        if data.epoch > epoch or (event.kind in ("TX", "RX") and (not up or data.epoch != epoch)):
            raise WireError(path, "断线或旧代际的帧不能发送或到达")
        if event.kind == "TX":
            if actor != source or data.frameId in self.frames or len(data.frameHex) != 2 * data.frameBytes:
                raise WireError(path, "发送端、帧编号或字节数不符")
            if data.arrivalMs != event.tMs + data.txMs + data.delayMs:
                raise WireError(path, "帧到达时刻与串行化及传播时延不符")
            self._reserve(event, source, parent_ms, path)
            self.frames[data.frameId] = event
            return
        tx = self.frames.get(data.frameId)
        if event.kind == "WIRE_DROP":
            stale = data.epoch != epoch
            # Every transition toggles the line, including during warm-up.
            was_up = not up if (epoch - data.epoch) % 2 else up
            if data.reason == "link_down":
                valid = not up and not stale and tx is None and actor == source
            elif data.reason == "link_changed_in_queue":
                valid = stale and was_up and tx is None and actor == source
            elif data.reason == "link_changed_in_flight":
                preheated = event.parentSeq is None and data.epoch <= self.initial.links[data.linkId].epoch
                valid = stale and was_up and actor == target and (tx is not None or preheated)
            else:
                valid = not stale and up and actor == target
            if not valid:
                raise WireError(path, "丢帧原因与端点、发送记录或链路代际不符")
        if tx is None:
            # Closed ports, queued frames invalidated before TX, or in-flight
            # frames from negative-time preheat can lack a visible TX.
            if event.kind == "RX" or data.frameId in self.frames or data.reason in ("injected", "tcp_first_data", "tcp_first_ack"):
                raise WireError(path, "帧未发送或已处理")
        elif (actor != target or event.parentSeq != tx.seq or event.tMs != tx.data.arrivalMs
              or tx.traceId != event.traceId or any(
                  getattr(tx.data, field) != getattr(data, field)
                  for field in ("from_", "to", "medium", "frameBytes", "linkId", "epoch")
              )):
            raise WireError(path, "帧归属、到达时刻或端点与发送记录不符")
        self.frames[data.frameId] = None

    def finish(self, end_ms):
        for tx in self.frames.values():
            if tx is not None and tx.data.arrivalMs <= end_ms:
                raise WireError(f"/payload/events/{tx.seq - 1}", "已到期的帧缺少接收或丢弃事件")


def _received(event):
    return event.kind == "RX" or (event.kind == "HANDOFF" and event.data.phase == "receive"
                                  and event.data.service == "network")


def _check_hops(packet, send, arrivals, index):
    """Each claimed hop needs a real, ordered TX/RX pair for this original."""
    # A trace can contain many copies (flooding and fragments).
    # Consume the earliest matching arrival, never the entire list as one route.
    # _Transport.frame has verified that every RX parent is its corresponding TX.
    remaining = iter(arrivals)
    previous = send.seq
    for hop, (source, target) in enumerate(pairwise(packet.path), 1):
        for rx in remaining:
            sender = rx.data.peer if rx.kind == "HANDOFF" else rx.data.from_
            if rx.parentSeq > previous and sender.nodeId == source and rx.nodeId == target:
                previous = rx.seq
                break
        else:
            raise WireError(f"/payload/metrics/packets/{index}/path/{hop}",
                            "逐包路径缺少同一原报按顺序发送和接收的帧")


def _check_loss_endpoint(packet, done, events, control, index):
    """Require a witnessed local data drop to terminate the unfragmented path."""
    if (done.kind != "LOST" or packet.fragments or done.parentSeq is None
            or packet.path[-1] == done.nodeId):
        return
    cause = events[done.parentSeq - 1]
    # A WIRE_DROP can be recorded at an endpoint that never received the frame.
    # Filtered flood copies and control traffic do not describe the data path.
    if (cause.kind != "DROP" or cause.data.reason != packet.reason
            or packet.reason in ("mac_filter", "duplicate")):
        return
    # Follow only this local branch. Programmable routers may emit several
    # decisions between RX and DROP. An absent parent proves no extra hop.
    while cause.traceId == packet.traceId and cause.nodeId == done.nodeId and cause.seq not in control:
        if cause.kind == "RX":
            raise WireError(f"/payload/metrics/packets/{index}/path",
                            "未分片原报的路径缺少已收帧并丢弃该报的设备")
        if cause.parentSeq is None:
            return
        cause = events[cause.parentSeq - 1]


def _role_choices(result):
    check_arp_roles(result.protocolRoles, "/payload/protocolRoles")
    if result.captureBuiltins and result.sourceDigests is None:
        raise WireError("/payload/captureBuiltins", "内置采集缺少输入记录标记")
    chosen = {}
    for node, choices in result.deviceRoles.items():
        path = "/payload/deviceRoles/" + node
        if node not in result.initial.nodes or not choices or not all(choices.values()):
            raise WireError(path, "回放中的设备不存在或本机协议选择为空")
        if result.sourceDigests is not None and any(
            version is not None and version not in result.sourceDigests
            for roles in choices.values() for version in roles.values()
        ):
            raise WireError(path, "本机协议版本缺少源码摘要")
        chosen[node] = overlay_roles(result.protocolRoles, choices)
    return chosen


def _check_selection(event, result, selections, path, suspended):
    node, data = event.nodeId, event.data
    if node is None:
        raise WireError(path, "协议事件缺少设备")
    local = result.deviceRoles.get(node, {})
    active = selections.get(node, result.protocolRoles)
    if event.kind in ("SWITCH", "RIP_RX"):
        protocol, role = ("bridge", "forward") if event.kind == "SWITCH" else ("rip", "receive")
        if (node, protocol) in suspended:
            raise WireError(path, "已停用的决策不能继续执行")
        choices = active.get(protocol, {})
        rows = (data,) if event.kind == "SWITCH" else data.entries
        if role in choices and (choices[role] is None or any(row.programId != choices[role] for row in rows)):
            raise WireError(path, "交换或路由程序与设备的有效版本不符")
        return
    overrides = local.get(data.protocol, {})
    disabled = data.role in overrides and overrides[data.role] is None
    control = suspended.get((node, data.protocol))
    if event.kind == "PROTOCOL_OFF":
        if (not disabled and control is None) or control != data.controlSeq:
            raise WireError(path, "协议关闭记录与本机选择不符")
        return
    versions = active.get(data.protocol, {})
    if disabled or control is not None:
        raise WireError(path, "本机已关闭的角色不得运行")
    if data.builtin:
        if not result.captureBuiltins or (data.role in versions and data.callback != "on_reply"):
            raise WireError(path, "内置处理与本轮协议角色或采集配置不符")
    elif data.role not in versions or data.programId != versions[data.role]:
        raise WireError(path, "协议事件与本轮角色不符")


def _invocation(event, sent, events, pending, path):
    """A callback may emit multiple actions interleaved with nested calls."""
    data = event.data
    key = data.callSeq
    if key is None:
        return
    if key != event.seq:
        base = pending.get(key)
        if base is None or data.invocation is not None:
            raise WireError(path, "调用索引缺少起始事件或重复结束")
        first, left = base
        if (any(getattr(first, k) != getattr(event, k) for k in ("tMs", "nodeId", "portId", "traceId"))
                or any(getattr(first.data, k) != getattr(data, k) for k in (
                    "programId", "protocol", "name", "layer", "lower", "role", "callback", "inputs"))
                or data.observations is not None):
            raise WireError(path, "同一次调用的上下文与采集输入不一致")
        if left == 1:
            del pending[key]
        else:
            pending[key] = first, left - 1
        return
    if not data.invocation:
        raise WireError(path, "调用首个动作缺少上下文")
    invocation = data.invocation
    meta = invocation.meta
    if (meta.now_ms, meta.node_id, meta.port_id) != (event.tMs, event.nodeId, event.portId):
        raise WireError(path, "调用时间、设备或端口不符")
    if data.callback == "on_timer":
        timer = events[event.parentSeq - 1] if event.parentSeq else None
        if (not timer or timer.kind != "EXTENSION" or timer.data.action != "wait"
                or timer.data.key != invocation.timerKey or timer.tMs + timer.data.delayMs != event.tMs
                or timer.nodeId != event.nodeId or timer.traceId != event.traceId
                or timer.data.protocol != data.protocol or timer.data.role != data.role):
            raise WireError(path, "定时回调与原等待动作不符")
    if data.lower != "bridge":
        origin = sent.data
        source = sent.nodeId == event.nodeId
        src, dst = origin.src, origin.dst
        local, peer = origin.traffic["srcPort"], origin.traffic["dstPort"]
        if (meta.initiator != source or meta.lower != data.lower
                or (meta.flow_id, meta.packet_id, meta.ordinal) != (origin.flowId, origin.packetId, origin.ordinal)
                or (meta.local_ip, meta.peer_ip) != ((src, dst) if source else (dst, src))
                or (meta.local_port, meta.peer_port) != ((local, peer) if source else (peer, local))):
            raise WireError(path, "扩展调用的原报和端点不匹配")
    if invocation.count > 1:
        pending[key] = event, invocation.count - 1


def check_completed(result: Completed):
    _check_playback(result, complete=True)


def check_prefix(result: Playback):
    """Check recorded facts without requiring a future terminal or timer."""
    if not result.inputDigest or not result.lab or result.endMs > result.lab.endMs:
        raise WireError("/payload/partial", "中断证据缺少原始输入或超出实验时间")
    _check_playback(result, complete=False)


def _check_playback(result: Playback, *, complete):
    lab = LabEvidence(result, complete=complete)
    selections = _role_choices(result)
    sends, terminals = {}, {}
    arrivals, echoes, queries = {}, {}, {}
    control = set()
    changes = ControlHistory(result)
    suspended = changes.suspended
    transport = _Transport(result.initial)
    routes = RouteHistory(result.initial)
    originals = set()
    invocations = {}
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
        changes.apply(event, path)
        lab.check(event, path)
        if event.kind == "ROUTE" or event.data.patch:
            routes.apply(event, path)
        check_record(event, result.sourceDigests, path)
        if event.kind in ("PROTOCOL", "PROTOCOL_OFF", "SWITCH", "RIP_RX"):
            _check_selection(event, result, selections, path, suspended)
        trace, data = event.traceId, event.data
        if event.kind in ("FORWARD", "SPLIT") and data.route is None:
            source = sends.get(trace)
            if (event.kind != "SPLIT" or not source or not source.data.dstMac
                    or (event.nodeId, data.ingress, data.egress) != (source.nodeId, source.portId, source.portId)):
                raise WireError(path, "只有手动指定外层地址的源端分片可以省略路由")
        if event.kind in ("PROTOCOL", "PROTOCOL_OFF"):
            check_line_call(event, result, path, from_send=trace in sends)
            sent = sends[trace].data if trace in sends else None
            check_service_call(event, result.events, sent, queries.get(trace), path,
                               direct=bool(result.lab and "ipv4" not in result.lab.enabled))
        elif event.kind == "DROP":
            check_disabled_drop(event, result.events, path)
        # Control branches share a trace with the waiting original. An ARP
        # receive/lookup can resume its data, so do not inherit through it.
        if trace in sends and trace not in terminals:
            if (event.kind in ("ICMP", "RIP_TX", "RIP_RX")
                    or (event.kind == "ARP" and data.outcome == "sent")
                    or (event.kind != "ARP" and event.parentSeq in control)):
                control.add(event.seq)
        if isinstance(data, ProtocolDecision):
            check_arp_input(event, result, path, from_send=trace in sends)
            if data.callback == "on_encode" and data.protocol == "ethernet":
                check_arp_send(event, result.events, path)
        elif isinstance(data, Frame):
            parent_ms = result.events[event.parentSeq - 1].tMs if event.parentSeq else None
            transport.frame(event, path, parent_ms)
            check_line_frame(event, result, selections.get(event.nodeId, result.protocolRoles), path)
            if event.kind == "TX":
                check_arp_send(event, result.events, path)
            if event.kind == "RX" and trace in arrivals and trace not in terminals and event.seq not in control:
                arrivals[trace].append(event)
        elif event.kind == "HANDOFF" and data.phase == "receive":
            if trace in arrivals and trace not in terminals and event.seq not in control:
                arrivals[trace].append(event)
        elif isinstance(data, LinkChange):
            transport.change(event, path)
        elif event.kind == "RIP_RX" and result.sourceDigests is not None:
            check_routes(event, result.events, path)
        elif event.kind == "BLOCKED":
            if (not result.lab or not event.portId or data.patch
                    or result.initial.nodes[event.nodeId].ports[event.portId].ip is not None):
                raise WireError(path, "无法核对未配置地址的端口")
        elif event.kind == "SEND":
            key = (data.flowId, data.ordinal)
            if data.dstMac is not None and (not result.lab or event.nodeId is None or not event.portId
                    or result.initial.nodes[event.nodeId].ports[event.portId].medium != "ethernet"
                    or not {"ipv4", "ethernet"} <= set(result.lab.enabled)
                    or data.traffic and data.traffic["kind"] not in ("udp", "ipv4")):
                raise WireError(path, "手动外层 MAC 需要以太网承载的 IPv4 或 UDP 输入")
            if data.ipBytes is not None and data.ipBytes < 32:
                t = data.traffic or {}
                if not (t.get("kind") == "ipv4" or t.get("kind") == "udp" and t.get("payload") and data.ipBytes >= 29):
                    raise WireError(path + "/data/ipBytes", "原报小于该业务允许的最小长度")
            if bool(data.traffic and data.traffic["kind"] == "extension") != (data.ipBytes is None):
                raise WireError(path + "/data/ipBytes", "原报类型与 IP 总长不符")
            if (data.traffic and data.traffic["kind"] == "udp" and "payload" in data.traffic
                    and len(data.traffic["payload"]) != 2 * (data.ipBytes - 28)):
                raise WireError(path + "/data/traffic/payload", "UDP 载荷长度与原报不符")
            if trace in sends or key in originals or data.packetId != len(sends) + 1:
                raise WireError(path, "原报标识重复或编号不连续")
            originals.add(key)
            sends[trace] = event
            arrivals[trace] = []
            if data.traffic and data.traffic["kind"] == "echo":
                echoes[trace] = ExchangeState()
            if data.traffic and data.traffic["kind"] == "dns":
                queries[trace] = DnsExchange(event, path)
        elif event.kind == "EXTENSION":
            if (event.nodeId, data.protocol) in suspended:
                raise WireError(path, "已停用的协议不能继续调用")
            if (event.nodeId is None or event.portId is None
                    or (data.inputs is not None) != (result.sourceDigests is not None)
                    or data.programId and result.sourceDigests is not None and data.programId not in result.sourceDigests):
                raise WireError(path, "扩展的采集、设备或程序版本不符")
            if data.lower != "bridge":
                sent = sends.get(trace)
                if not sent or not sent.data.traffic or sent.data.traffic["kind"] != "extension":
                    raise WireError(path, "扩展调用缺少对应业务")
            _invocation(event, sends.get(trace), result.events, invocations, path)
        elif event.kind == "ECHO":
            check_echo(event, sends.get(trace), terminals.get(trace), echoes.get(trace), result.events, path)
        elif event.kind == "SPLIT":
            if trace not in sends or len(data.headersOut) < 2:
                raise WireError(path, "分片缺少原报或输出片")
            check_split(event, path)
            fragments[trace] += len(data.headersOut)
        elif isinstance(data, Reassembled):
            if (trace not in sends or len(set(data.relatedSeq)) != len(data.relatedSeq)
                    or any(not _received(result.events[n - 1]) or result.events[n - 1].traceId != trace
                           or result.events[n - 1].nodeId != event.nodeId
                           for n in data.relatedSeq)):
                raise WireError(path, "重组引用必须属于本机同一原报，且不可重复")
            if trace in echoes:
                check_echo_body(event, result.events, sends[trace].data, echoes[trace], path)
        elif event.kind in ("DELIVER", "LOST"):
            if trace not in sends or trace in terminals:
                raise WireError(path, "原报未发送或已进入终态")
            sent = sends[trace].data
            if event.kind == "DELIVER" and (data.dst, data.ipBytes) != (sent.dst, sent.ipBytes):
                raise WireError(path, "交付目标或长度与原报不符")
            if event.kind == "DELIVER" and sent.ipBytes is None:
                delivery = result.events[event.parentSeq - 1] if event.parentSeq else None
                if (not delivery or delivery.kind != "EXTENSION" or delivery.traceId != trace
                        or delivery.nodeId != event.nodeId or delivery.tMs != event.tMs
                        or delivery.data.protocol != sent.traffic["protocol"] or delivery.data.action != "up"
                        or delivery.data.opened):
                    raise WireError(path, "交付缺少接收端的顶层协议输出")
            if trace in echoes and event.kind == "DELIVER":
                start = echoes[trace].previous
                if (echoes[trace].phase != "received" or event.parentSeq != start
                        or result.events[start - 1].tMs != event.tMs):
                    raise WireError(path, "回显交付缺少对应的收到请求事件")
            terminals[trace] = event
        if trace in echoes and event.kind in ("FORWARD", "SPLIT"):
            check_headers(event, sends[trace].data, echoes[trace].phase, path)
        if trace in echoes:
            echoes[trace].track_reply(event, sends[trace], result.events)
        if trace in queries:
            active = selections.get(event.nodeId, result.protocolRoles)
            queries[trace].advance(event, result, active, terminals.get(trace), path)
        elif event.kind == "DNS" or event.kind == "PROTOCOL" and data.protocol == "dns":
            raise WireError(path, "DNS 事件没有对应业务")

    if not complete:
        return
    if invocations:
        raise WireError("/payload/events", "回放缺少同一次调用返回的动作")
    changes.finish()
    lab.finish()
    transport.finish(result.endMs)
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
        if send.traceId in queries:
            queries[send.traceId].finish(done, f"/payload/metrics/packets/{i}")
        if send.data.traffic and send.data.traffic["kind"] == "echo":
            probe = echoes[send.traceId]
            phase, peer = probe.phase, probe.peer
            if probe.pending:
                raise WireError(f"/payload/events/{probe.pending - 1}", "回显应答到达后缺少接收或丢弃结果")
            if (done.kind == "DELIVER" and (phase not in ("reply", "returned", "ignored")
                                           or peer != done.nodeId)
                    or done.kind == "LOST" and peer is not None):
                raise WireError(f"/payload/metrics/packets/{i}", "回显状态与去程交付不一致")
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
            and packet.path and packet.path[0] == send.nodeId
            and (done.kind != "DELIVER" or packet.path[-1] == done.nodeId)
        ):
            raise WireError(f"/payload/metrics/packets/{i}", "逐包记录与事件不符")
        _check_hops(packet, send, arrivals[send.traceId], i)
        _check_loss_endpoint(packet, done, result.events, control, i)
