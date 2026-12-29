"""Digital line service between the frame codec and the scheduled cable."""
from netsim.api.decisions import BadDecision


def encode(ctx, port_id, frame):
    """Return packed levels. The link rate always counts information bits."""
    if not ctx.allow_protocol("line", "send", port_id=port_id):
        return None, "disabled_line_send"

    def check_size(result):
        if result["action"] == "send" and len(result["raw"]) not in (len(frame), 2 * len(frame)):
            raise BadDecision("每个信息位需要一个或两个电平样值")

    choice = ctx.decide("line", "send", "on_encode", port_id=port_id, payload=frame, validate=check_size)
    if choice is None:
        ctx.observe_builtin("line", "send", "on_encode", port_id=port_id, inputs=dict(payload=frame),
                            result=dict(action="send", raw=frame, reason="不归零码，逐位发送"))
        return frame, None
    if choice["action"] == "drop":
        return None, "line_encode_drop"
    return choice["raw"], None


def decode(ctx, port_id, levels, frame):
    """Never hand a corrupted or mismatched frame to an upper layer."""
    if not ctx.allow_protocol("line", "receive", port_id=port_id):
        return "disabled_line_receive"
    choice = ctx.decide("line", "receive", "on_decode", port_id=port_id, raw=levels)
    if choice is None:
        ctx.observe_builtin("line", "receive", "on_decode", port_id=port_id, inputs=dict(raw=levels),
                            result=dict(action="accept", payload=levels, reason="不归零码，逐位接收"))
        decoded = levels
    elif choice["action"] == "drop":
        return "line_decode_drop"
    else:
        decoded = choice["payload"]
    return None if decoded == frame else "line_decode_mismatch"
