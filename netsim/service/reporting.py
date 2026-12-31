"""Source-free, read-only report material for a full round or a precise prefix."""
from copy import deepcopy

from netsim.hardware.communication import communication
from netsim.hardware.signals import bindings
from netsim.hardware.timeline import actions, active_controls, at_cursor, evidence
from netsim.report import aggregate
from netsim.wire import LIMITS, WireError, validate_message
from netsim.wire.calls import source_digests
from netsim.wire.common import Id, Model, Prefix, check_size
from netsim.wire.runtime import configurations
from netsim.wire.workspace import fields, parse

from .files import verify_pair


class Target(Model):
    nodeId: Id
    prefix: Prefix


def _conditions(project, result):
    lab = result.get("lab") or {}
    capture = dict(inputs=result.get("sourceDigests") is not None, builtins=result.get("captureBuiltins", False))
    base = dict(capture=capture, enabled=lab.get("enabled"), endMs=lab.get("endMs"),
                sourceDigests=result.get("sourceDigests"))
    if project:
        base.update(settings=project["settings"], bindings=bindings(project),
                    configurations=configurations(project), objective=project.get("objective"))
        if result.get("inputDigest"):
            base["sourceDigests"] = source_digests(project)
    return deepcopy(base)


def report_data(body):
    fields(body, ["message"], ["project", "seq", "linkId", "route"])
    project, message = body.get("project"), body["message"]
    if project is None:
        validate_message(message)
        if message["type"] != "run.completed":
            raise WireError("/message", "报告需要已完成的回放")
        result = message["payload"]
    else:
        result = verify_pair(project, message, required=False)
    link, route = body.get("linkId"), None
    if link is not None and (not isinstance(link, str) or link not in result["initial"]["links"]):
        raise WireError("/linkId", "请选择回放中的链路")
    if body.get("route") is not None:
        target = parse(Target, body["route"])
        route = target.nodeId, target.prefix
    cursor, visible, _, _ = at_cursor(message, body.get("seq"), None, None)
    report = aggregate(message["runId"], result, seq=cursor["seq"], link_id=link, route=route,
                       separate_cutoff=True)
    # The last event can precede the end of a quiet observation window.
    report["lastEventMs"] = report.pop("tMs")
    report["tMs"] = cursor["tMs"]
    report.update(scope="round" if body.get("seq") is None else "prefix", cursor=cursor,
                  verifiedInput=bool(project and result.get("inputDigest")),
                  inputDigest=message["payload"].get("inputDigest"), conditions=_conditions(project, result),
                  units=dict(time="ms", length="B", metric="跳"), route=deepcopy(body.get("route")),
                  actions=actions(project, visible, cursor), activeControls=active_controls(visible),
                  communication=communication(visible, cursor),
                  **evidence(visible))
    check_size(report, LIMITS["maxResultBytes"])
    return report
