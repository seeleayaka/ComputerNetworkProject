"""Read-only, meter-neutral evidence for native and historical results."""
from netsim.hardware.communication import communication
from netsim.hardware.observe import verify_prefix
from netsim.hardware.signals import collect
from netsim.hardware.timeline import actions, active_controls, at_cursor, evidence
from netsim.wire import LIMITS, WireError, validate_message, validate_project
from netsim.wire.common import check_size
from netsim.wire.workspace import fields

from .files import verify_pair

MAX_PAGE = 2000


def observe(body):
    fields(body, ["message"], ["project", "seq", "nodeId", "traceId", "offset", "limit"])
    offset, limit = body.get("offset", 0), body.get("limit", MAX_PAGE)
    if type(offset) is not int or offset < 0:
        raise WireError("/offset", "读数偏移须为非负整数")
    if type(limit) is not int or not 1 <= limit <= MAX_PAGE:
        raise WireError("/limit", f"每页读数须为 1 到 {MAX_PAGE} 之间的整数")
    project, message = body.get("project"), body["message"]
    interrupted = isinstance(message, dict) and message.get("type") == "run.error"
    if interrupted:
        validate_message(message)
        result = message["payload"].get("partial")
        if not result:
            raise WireError("/message", "本轮没有可核验的中断事件")
        if project is not None:
            validate_project(project)
            verify_prefix(project, result)
        message = dict(message, payload=result)
    elif project is None:
        validate_message(message)
        if message["type"] != "run.completed":
            raise WireError("/message", "只读观察需要完整回放")
        result = message["payload"]
    else:
        result = verify_pair(project, message, required=False)
    cursor, visible, selected, state = at_cursor(message, body.get("seq"), body.get("nodeId"), body.get("traceId"))
    if interrupted:
        cursor.update(interrupted=True, complete=False)
    data = dict(cursor=cursor, state=state, actions=actions(project, visible, cursor), activeControls=active_controls(visible),
                communication=communication(visible, cursor),
                verifiedInput=bool(project and result.get("inputDigest")),
                **evidence(selected), **collect(project, result, selected, cursor["nodeId"], offset, limit))
    check_size(data, LIMITS["maxResultBytes"])
    return data
