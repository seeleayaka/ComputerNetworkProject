"""Validate administrative changes against earlier events, without running a stack."""
from .common import WireError


class ControlHistory:
    def __init__(self, result):
        self.result = result
        self.suspended = {}
        self.controls = set()
        self.directions = set()
        self.marked = set()
        self.arp = {node: state.arp for node, state in result.initial.nodes.items()}
        self.pending = []
        self.origin = None

    def _command(self, event, path):
        cmd = event.data.command
        parent = self.result.events[event.parentSeq - 1] if event.parentSeq else None
        if (not self.result.lab or event.data.patch or event.data.index in self.controls
                or event.nodeId != cmd.nodeId or event.portId != getattr(cmd, "portId", None)
                or bool(parent) != bool(cmd.when)
                or parent and (parent.kind != "TRIGGER" or parent.data.group != "controls"
                               or parent.data.index != event.data.index or event.tMs != parent.data.dueMs)
                or not parent and event.tMs != cmd.tMs):
            raise WireError(path, "动态操作的目标、触发或时刻不符")
        self.controls.add(event.data.index)
        if cmd.kind == "protocol":
            key = cmd.nodeId, cmd.protocol
            if cmd.enabled:
                self.suspended.pop(key, None)
            else:
                self.suspended[key] = event.seq
        elif cmd.kind == "direction":
            if cmd.linkId not in self.result.initial.links:
                raise WireError(path, "定向操作的链路不存在")
            key = cmd.linkId, cmd.nodeId, cmd.portId
            (self.directions.discard if cmd.up else self.directions.add)(key)
        elif cmd.kind == "arpClear":
            self.origin = event
            self.pending = sorted((row.ip for row in self.arp[cmd.nodeId] if row.portId == cmd.portId
                                   and cmd.targetIp in (None, row.ip)), reverse=True)

    def _flush(self, event, path):
        origin = self.origin
        data = event.data
        if (not self.pending or (event.traceId, event.tMs, event.nodeId, event.portId, event.parentSeq)
                != (origin.traceId, origin.tMs, origin.nodeId, origin.portId, origin.seq)
                or data.op != "flush" or data.portId != event.portId or data.targetIp != self.pending.pop()):
            raise WireError(path, "手动清表缺少对应的操作或已有缓存")
        remaining = [row for row in self.arp[event.nodeId]
                     if (row.portId, row.ip) != (event.portId, data.targetIp)]
        if (len(data.patch) != 1 or data.patch[0].path != f"/nodes/{event.nodeId}/arp"
                or data.patch[0].value != remaining):
            raise WireError(path, "手动清表必须只删除选定的缓存")
        self.origin = event

    def apply(self, event, path):
        if event.kind == "ARP" and event.data.outcome == "manual":
            self._flush(event, path)
        elif self.pending:
            raise WireError(path, "清表操作缺少实际删除的记录")
        if event.kind == "CONTROL":
            self._command(event, path)
        elif event.kind == "TX" and (event.data.linkId, event.nodeId, event.portId) in self.directions:
            self.marked.add(event.seq)
        elif event.kind in ("RX", "WIRE_DROP"):
            reason = getattr(event.data, "reason", None)
            if (reason == "direction_down" and event.parentSeq not in self.marked
                    or event.parentSeq in self.marked and reason not in (
                        "direction_down", "link_changed_in_flight", "injected", "tcp_first_data", "tcp_first_ack")):
                raise WireError(path, "定向丢帧与实际发送方向或停用时刻不符")
        for patch in event.data.patch:
            if patch.path.endswith("/arp"):
                self.arp[patch.path.split("/")[2]] = patch.value

    def finish(self):
        if self.pending:
            raise WireError("/payload/events", "回放缺少实际清表结果")
