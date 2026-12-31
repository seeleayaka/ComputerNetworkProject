"""Tie each visible physical sample to its actual, scheduled one-hop frame."""
from .common import WireError


def _line(event, role):
    return (event and event.kind in ("PROTOCOL", "PROTOCOL_OFF")
            and (event.data.protocol, event.data.role) == ("line", role))


def _actor(event):
    return event.nodeId, event.portId, event.traceId


def _parent(event, events):
    return events[event.parentSeq - 1] if event.parentSeq else None


def _following(event, events):
    return events[event.seq] if event.seq < len(events) else None


def _match(event, parent):
    return (event and event.parentSeq == parent.seq and event.tMs == parent.tMs
            and _actor(event) == _actor(parent))


def _require_drop(event, events, reason, path):
    after = _following(event, events)
    if not (_match(after, event) and after.kind == "DROP" and after.data.reason == reason):
        raise WireError(path, "物理层未通过的帧缺少本端丢弃记录")


def check_line_call(event, result, path, *, from_send):
    data, events = event.data, result.events
    if data.protocol != "line":
        return
    if data.role == "receive":
        parent = _parent(event, events)
        if parent is None:
            if from_send:
                raise WireError(path, "业务的物理层接收缺少对应收帧")
        elif not (parent.kind == "RX" and _match(event, parent) and event.seq == parent.seq + 1):
            raise WireError(path, "物理层接收与本端收帧不匹配")
    if event.kind == "PROTOCOL_OFF":
        _require_drop(event, events, f"disabled_line_{data.role}", path)
    elif data.action == "drop":
        reason = "line_encode_drop" if data.role == "send" else "line_decode_drop"
        _require_drop(event, events, reason, path)
    elif data.builtin:
        source, target = ("payload", "raw") if data.role == "send" else ("raw", "payload")
        if data.inputs[source] != data.outputs[target]:
            raise WireError(path, "内置不归零码不应改变输入比特")


def check_line_frame(event, result, active, path):
    events = result.events
    if result.lab and "line" not in result.lab.enabled:
        if event.kind == "TX" and event.data.preheatLevels is not None:
            raise WireError(path, "未选线路编码，不能附加电平样值")
        return
    roles = active.get("line", {})
    if event.kind == "TX":
        source = _parent(event, events)
        frame = event.data.frameHex.lower()
        ready = event.tMs - event.data.queuedMs
        required = "send" in roles or result.captureBuiltins
        if "send" in roles and roles["send"] is None:
            raise WireError(path, "物理层发送已关闭")
        if ready < 0 and source is None and required:
            levels = event.data.preheatLevels
            if "send" not in roles and levels != frame:
                raise WireError(path, "预热期间的不归零码与原帧不符")
        elif "preheatLevels" in event.data.model_fields_set:
            raise WireError(path, "仅预热期间编码并跨零时刻排队的帧可含独立样值")
        elif source and source.kind == "LAB_INPUT" and source.data.body.get("levels"):
            if source.data.body["payload"].lower() != frame or _actor(source) != _actor(event):
                raise WireError(path, "直接注入的电平不对应本机输入")
            levels = source.data.body["levels"].lower()
        elif _line(source, "send"):
            if (source.kind != "PROTOCOL" or source.data.action != "send"
                    or _actor(source) != _actor(event) or source.tMs != ready
                    or source.data.inputs and source.data.inputs["payload"] != frame):
                raise WireError(path, "物理层编码与端口、入队时间或原帧不符")
            levels = source.data.outputs["raw"]
        elif required:
            raise WireError(path, "线上发送缺少物理层编码")
        else:
            return
        if not isinstance(levels, str) or len(levels) not in (len(frame), len(frame) * 2):
            raise WireError(path, "物理层编码输入或样值数与帧不符")
        try:
            if bytes.fromhex(levels).hex() != levels:
                raise ValueError
        except ValueError:
            raise WireError(path, "物理层样值应为按位打包的字节") from None
    elif event.kind == "RX":
        tx = _parent(event, events)
        source = _parent(tx, events)
        frame = tx.data.frameHex.lower()
        levels = source.data.outputs["raw"] if _line(source, "send") else tx.data.preheatLevels or frame
        if source and source.kind == "LAB_INPUT" and source.data.body.get("levels"):
            levels = source.data.body["levels"].lower()
        target = _following(event, events)
        if "receive" in roles or result.captureBuiltins:
            if not _line(target, "receive") or not _match(target, event):
                raise WireError(path, "线上到达缺少物理层接收记录")
            if target.kind == "PROTOCOL_OFF":
                return
            if target.data.inputs and target.data.inputs["raw"] != levels:
                raise WireError(path, "接收电平与发送端输出不符")
            if target.data.action == "drop":
                return
            decoded, cause = target.data.outputs["payload"], target
        else:
            decoded, cause = levels, event
        if decoded != frame:
            _require_drop(cause, events, "line_decode_mismatch", path)
