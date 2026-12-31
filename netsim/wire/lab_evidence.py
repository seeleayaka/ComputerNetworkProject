"""Check input/output ancestry even on a standalone replay without its project."""
from .common import WireError
from .lab import participants
from .packets import ethernet_bytes, ppp_payload

OWNER = {"SWITCH": "bridge", "ARP": "arp", "RIP_RX": "rip", "RIP_TX": "rip",
         "ECHO": "icmp", "ICMP": "icmp", "DNS": "dns", "FORWARD": "ipv4", "SPLIT": "ipv4",
         "REASSEMBLED": "ipv4", "SUBNET": "ipv4"}


class LabEvidence:
    def __init__(self, result, *, complete=True):
        self.result = result
        self.enabled = participants(result.lab.enabled) if result.lab else None
        self.inputs = {}
        self.keys = set()
        self.pending = {}
        self.handoffs = set()
        self.drops = {}
        if complete and result.lab and result.lab.endMs != result.endMs:
            raise WireError("/payload/lab/endMs", "实验截止时间不符")

    def finish(self):
        if self.pending or self.handoffs or self.drops:
            seq = next(iter(self.pending or self.handoffs or self.drops))
            raise WireError(f"/payload/events/{seq - 1}", "收帧或透明交接缺少对应处理结果")

    def _local(self, event, task):
        """Follow each native RX through its own decoder, including flooded copies."""
        if task.body["kind"] == "arp":
            return
        if event.kind == "RX":
            self.pending[event.seq] = event
            return
        rx = self.pending.get(event.parentSeq)
        if not rx or (rx.nodeId, rx.portId, rx.tMs, rx.traceId) != (
                event.nodeId, event.portId, event.tMs, event.traceId):
            return
        if event.kind in ("PROTOCOL", "PROTOCOL_OFF", "EXTENSION"):
            self.pending[event.seq] = self.pending.pop(event.parentSeq)
        elif event.kind in ("DROP", "LAB_OUTPUT", "SWITCH"):
            return self.pending.pop(event.parentSeq)

    def _output(self, event, rx, body, path):
        data = event.data
        port = self.result.initial.nodes[event.nodeId].ports[event.portId]
        medium = "bits" if body["kind"] == "bits" else port.medium
        if not rx or not rx.parentSeq or data.medium != medium:
            raise WireError(path, "交付介质或本机接收不一致")
        tx = self.result.events[rx.parentSeq - 1]
        if tx.kind != "TX":
            raise WireError(path, "交付缺少发送帧")
        raw = bytes.fromhex(tx.data.frameHex)
        if medium == "ethernet":
            frame = ethernet_bytes(raw)
            dst, src, tag = frame[:6].hex(":"), frame[6:12].hex(":"), int.from_bytes(frame[12:14])
            if (frame[6] & 1 or dst not in ("ff:ff:ff:ff:ff:ff", (port.mac or "").lower())
                    or (data.dst, data.src, data.etherType) != (dst, src, tag)):
                raise WireError(path, "交付地址或类型与收到的帧不符")
            payload = frame[14:]
        else:
            if any(v is not None for v in (data.src, data.dst, data.etherType)):
                raise WireError(path, "非以太网接收不应包含帧头字段")
            payload = ppp_payload(raw) if medium == "ppp" else raw
            if medium == "bits" and payload.hex() != body["payload"].lower():
                raise WireError(path, "交付比特与输入不一致")
        if payload.hex() != data.payload:
            raise WireError(path, "交付内容与接收字节的解码结果不符")

    def check(self, event, path):
        data, kind = event.data, event.kind
        if self.enabled is not None:
            owner = getattr(data, "protocol", OWNER.get(kind))
            if owner and owner not in self.enabled:
                raise WireError(path, "调用了本次实验未选配的协议")
        if kind == "HANDOFF":
            self._handoff(event, path)
            return
        if kind == "DROP" and event.parentSeq in self.drops:
            cause = self.drops.pop(event.parentSeq)
            if (cause.nodeId, cause.portId, cause.traceId, cause.tMs, cause.data.reason) != (
                    event.nodeId, event.portId, event.traceId, event.tMs, data.reason):
                raise WireError(path, "透明交接丢失与丢弃原因不一致")
        origin = self.inputs.get(event.traceId)
        rx = self._local(event, origin[1]) if origin else None
        if kind not in ("LAB_INPUT", "LAB_OUTPUT", "TRIGGER"):
            return
        if self.enabled is None or data.patch:
            raise WireError(path, "本层输入、输出和触发必须属于实验且不能直接修改设备状态")
        parent = self.result.events[event.parentSeq - 1] if event.parentSeq else None
        if kind == "TRIGGER":
            if (not parent or event.tMs != parent.tMs or data.dueMs < event.tMs
                    or event.nodeId is not None or event.portId is not None):
                raise WireError(path, "条件触发缺少正确来源或时间")
            return
        if not event.nodeId or not event.portId:
            raise WireError(path, "实验输入或输出缺少端口")
        key = data.inputId, data.ordinal
        if kind == "LAB_INPUT":
            task = next((t for t in self.result.lab.inputs if t.id == data.inputId), None)
            if (not task or task.body != data.body or data.ordinal > task.count or key in self.keys
                    or event.traceId in self.inputs or (task.nodeId, task.portId) != (event.nodeId, event.portId)
                    or bool(task.when) != bool(parent)
                    or parent and (parent.kind != "TRIGGER" or parent.data.group != "inputs")):
                raise WireError(path, "本层输入与实验计划不一致")
            due = parent.data.dueMs if parent else task.startMs
            if event.tMs != due + (data.ordinal - 1) * task.intervalMs:
                raise WireError(path, "本层输入时刻不符")
            self.keys.add(key)
            self.inputs[event.traceId] = key, task
            return
        if (not origin or origin[0] != key or not parent or parent.traceId != event.traceId
                or parent.tMs != event.tMs
                or (parent.nodeId, parent.portId) != (event.nodeId, event.portId)):
            raise WireError(path, "本层交付与本机接收来源不一致")
        self._output(event, rx, origin[1].body, path)
        medium = data.medium
        if parent.kind == "PROTOCOL" and (parent.data.protocol != "line" or medium == "bits"):
            call = parent.data
            codec = "line" if medium == "bits" else medium
            if (call.protocol != codec or call.role != "receive" or call.action != "accept"
                    or call.outputs.get("payload") != data.payload):
                raise WireError(path, "交付与实际解码输出不一致")
            if medium == "ethernet" and (data.src, data.dst, data.etherType) != (
                    call.outputs["src"], call.outputs["dst"], call.outputs["ether_type"]):
                raise WireError(path, "交付帧头与解码输出不符")
        elif self.result.captureBuiltins or parent.kind not in ("RX", "PROTOCOL"):
            raise WireError(path, "交付缺少解码记录")

    def _handoff(self, event, path):
        d = event.data
        if self.enabled is None or d.patch or not event.nodeId or not event.portId:
            raise WireError(path, "服务交接需要实验计划与本机端口")
        peer = self.result.initial.nodes.get(d.peer.nodeId) if d.peer else None
        port = peer.ports.get(d.peer.portId) if peer else None
        if d.peer and not port:
            raise WireError(path, "服务交接端口不存在")
        if d.service == "neighbor":
            if (d.phase != "resolve" or "arp" in self.enabled or not d.targetIp or d.raw or d.reason
                    or d.opened or (port and (port.ip, port.mac) != (d.targetIp, d.mac))
                    or not port and d.mac):
                raise WireError(path, "给定邻接与实际地址或选配不符")
            return
        if (not port or d.phase == "resolve" or d.mac or bool(d.reason) != (d.phase == "drop")
                or (not d.raw and not (d.service == "stream" and d.opened))
                or d.service == "network" and "ipv4" not in self.enabled
                or d.service == "datagram" and "ipv4" in self.enabled
                or d.service == "stream" and "tcp" in self.enabled):
            raise WireError(path, "透明交接方式与选配或内容不符")
        if d.phase == "send":
            if event.tMs < self.result.endMs:
                self.handoffs.add(event.seq)
            return
        cause = self.result.events[event.parentSeq - 1] if event.parentSeq else None
        if (not cause or cause.kind != "HANDOFF" or cause.data.phase != "send"
                or cause.traceId != event.traceId or event.tMs != cause.tMs + 1 or cause.seq not in self.handoffs
                or (cause.nodeId, cause.portId) != (d.peer.nodeId, d.peer.portId)
                or (cause.data.peer.nodeId, cause.data.peer.portId) != (event.nodeId, event.portId)
                or any(getattr(cause.data, k) != getattr(d, k) for k in ("service", "raw", "opened", "targetIp"))):
            raise WireError(path, "服务交接的端口、时刻或字节不对应")
        self.handoffs.remove(cause.seq)
        if d.phase == "drop":
            if d.reason not in ("injected", "tcp_first_data", "tcp_first_ack") or (
                    d.reason == "injected" and d.service != "network") or (
                    d.reason.startswith("tcp_") and "tcp" not in self.enabled):
                raise WireError(path, "透明交接丢失原因与选配不符")
            self.drops[event.seq] = event
