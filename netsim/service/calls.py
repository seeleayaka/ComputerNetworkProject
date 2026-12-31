"""Read-only, paged callback selection for both portable test formats."""
from copy import deepcopy

from netsim.extract import _library
from netsim.wire import LIMITS, WireError, validate_experiment
from netsim.wire.calls import recorded_calls
from netsim.wire.common import check_size
from netsim.wire.release import check_eligibility
from netsim.wire.project import Project
from netsim.wire.workspace import fields

from .files import verify_pair


def _groups(events):
    # Multiple actions can surround an entire lower stack invocation.
    groups = {}
    for event in events:
        if event["kind"] == "EXTENSION":
            key = event["data"].get("callSeq") or event["seq"]
            groups.setdefault(key, []).append(event)
    for event in events:
        data = event["data"]
        if event["kind"] == "EXTENSION":
            if event["seq"] in groups:
                yield groups[event["seq"]], None, data["protocol"], data["role"], data["callback"], data, None
        else:
            for index, row in enumerate(recorded_calls(event["kind"], data)):
                yield [event], index if event["kind"] == "RIP_RX" else None, *row


def _detail(project, origin, group, row, result):
    info = dict(origin=origin, inputs=row.get("inputs"), outputs=result, observations=row.get("observations"),
                trialType=None, payload=None)
    if group[0]["kind"] == "EXTENSION":
        invocation = row.get("invocation")
        info["outputs"] = [{k: v for k, v in e["data"].items()
                            if k in ("action", "note", "outputs", "key", "delayMs", "opened", "close")}
                           for e in group]
        if invocation:
            info["inputs"] = dict(row["inputs"], meta=invocation["meta"], timerKey=invocation["timerKey"])
        if origin["reason"] is None:
            call = dict(info["inputs"], programId=row["programId"], callback=row["callback"])
            # Include only this protocol and the declarations it depends on.
            items = {x["id"]: x for x in project["extensions"]}
            chain, key = [], row["protocol"]
            while key in items:
                chain.append(items[key])
                key = items[key]["lower"]
            info.update(trialType="extension.test",
                        payload=dict(extensions=chain, protocol=row["protocol"], calls=[call]))
    elif origin["reason"] is None:
        case = dict(protocol=origin["protocol"], role=origin["role"],
                    callback=origin["callback"], inputs=row["inputs"])
        test = dict(format="python-lab-experiment", version=1,
                    protocols=_library(project, case, row["programId"]),
                    steps=[dict(id="call", case=case, expect=result, instance=origin["nodeId"])])
        validate_experiment(test)
        info.update(trialType="protocol.chain", payload=dict(experiment=test))
    return info


def calls(body):
    fields(body, ["project", "message"], ["seq", "entry", "offset", "limit"])
    offset, limit = body.get("offset", 0), body.get("limit", 500)
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 2000:
        raise WireError("/offset", "偏移须为非负整数，每页 1 至 2000 次调用")
    project, message = body["project"], body["message"]
    result = verify_pair(project, message, required=False)
    seq, entry = body.get("seq"), body.get("entry")
    events = result["events"]
    if seq is None and entry is not None or seq is not None and (
            type(seq) is not int or not 1 <= seq <= len(events)):
        raise WireError("/seq", "请选择有效的回放事件")
    if seq is not None:
        rip = events[seq - 1]["kind"] == "RIP_RX"
        if rip and (type(entry) is not int or entry < 0) or not rip and entry is not None:
            raise WireError("/entry", "仅 RIP_RX 需要从零开始的条目序号")
    try:
        check_eligibility(Project.model_validate(project))
        supported = True
    except WireError:
        supported = False
    total, page = 0, []
    digests = result.get("sourceDigests") or {}
    for group, at, protocol, role, callback, row, output in _groups(events):
        if seq is not None and (at != entry or not any(e["seq"] == seq for e in group)):
            continue
        total += 1
        if seq is None and not offset < total <= offset + limit:
            continue
        event = group[0]
        version, reason = row.get("programId"), None
        if not version and not row.get("builtin"):
            reason = "disabled"
        elif row.get("inputs") is None:
            reason = "not_captured"
        elif row.get("builtin"):
            reason = "builtin"
        elif event["kind"] == "EXTENSION" and not row.get("invocation"):
            reason = "missing_context"
        elif not supported:
            reason = "unsupported"
        origin = {k: event[k] for k in ("seq", "tMs", "traceId", "nodeId", "portId")}
        origin.update(build=result["build"], runId=message["runId"], entry=at,
                      eventSeq=[e["seq"] for e in group], protocol=protocol, role=role, callback=callback,
                      programId=version, sourceDigest=digests.get(version), reason=reason)
        if seq is not None:
            info = _detail(project, origin, group, row, output)
            check_size(info, LIMITS["maxResultBytes"])
            return deepcopy(info)
        page.append(origin)
    if seq is not None:
        raise WireError("/seq", "所选事件或条目没有对应的协议调用")
    listing = dict(total=total, offset=offset, calls=page)
    check_size(listing, LIMITS["maxResultBytes"])
    return listing
