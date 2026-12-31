"""Compare frozen inputs and actual evidence; never run a project in this module."""
from hashlib import sha256

from netsim.hardware.timeline import evidence
from netsim.study.variables import variables
from netsim.wire import LIMITS, WireError
from netsim.wire.calls import computation_inputs, input_digest
from netsim.wire.common import check_size
from netsim.wire.workspace import fields

from .files import open_file

_MISSING = object()


def _redact(value):
    if value is _MISSING:
        return None
    if isinstance(value, list):
        return [_redact(v) for v in value]
    if isinstance(value, dict):
        # Only source text, never a flow's source node.
        return {k: dict(sha256=sha256(v.encode()).hexdigest()) if k == "source" and "revision" in value
                else _redact(v) for k, v in value.items()}
    return value


def _diff(left, right, path=""):
    if type(left) is type(right) and left == right:
        return
    if isinstance(left, list) and isinstance(right, list):
        # ID-based entities are independent of storage order. Ordered jobs keep their indices.
        keyed = path.rsplit("/", 1)[-1] in {"nodes", "links", "programs", "ports", "extensions", "flows"}
        if keyed and all(isinstance(item, dict) and "id" in item for item in left + right):
            left, right = ({v["id"]: v for v in values} for values in (left, right))
        else:
            left, right = (dict(enumerate(values)) for values in (left, right))
    if "/programs/" in path and path.endswith("/source"):
        left, right = (dict(sha256=sha256(source.encode()).hexdigest()) for source in (left, right))
        yield dict(path=path, change="changed", left=left, right=right)
    elif isinstance(left, dict) and isinstance(right, dict):
        for key in sorted(left.keys() | right.keys()):
            yield from _diff(left.get(key, _MISSING), right.get(key, _MISSING), f"{path}/{key}")
    else:
        op = "added" if left is _MISSING else "removed" if right is _MISSING else "changed"
        yield dict(path=path, change=op, left=_redact(left), right=_redact(right))


def _side(file, key):
    opened = open_file({"file": file})
    if opened["kind"] not in ("record", "replay"):
        raise WireError(f"/{key}", "请选择实验记录或历史回放")
    msg = opened["message"]
    project, result = opened.get("project"), msg["payload"]
    cursor = dict(runId=msg["runId"], build=result["build"], seq=len(result["events"]), tMs=result["endMs"])
    summary = dict(cursor=cursor, name=opened.get("name", ""), inputDigest=result.get("inputDigest"),
                   verifiedInput=bool(project and result.get("inputDigest") and opened.get("verifiedInput", True)),
                   warnings=opened["warnings"],
                   capture=dict(inputs=result.get("sourceDigests") is not None, builtins=bool(result.get("captureBuiltins"))),
                   **evidence(result["events"]))
    return summary, project, result


def _one_parameter(left, right, left_digest, target_digest):
    candidates = {v.id: v for v in variables(right)}
    choices = {key: v.describe(right)["current"] for key, v in candidates.items()}
    changed = []
    for variable in variables(left):
        key = variable.id
        if key in choices and choices[key] != variable.describe(left)["current"]:
            if variable.inherited(left) and candidates[key].inherited(right):
                continue
            changed.append(variable)
    if len(changed) != 1:
        return None
    variable, = changed
    value = choices[variable.id]
    old = variable.describe(left)["current"]
    other = candidates[variable.id]
    forward = variable.low <= value <= variable.high and input_digest(variable.derive(left, value, 0)) == target_digest
    if not forward and not (other.low <= old <= other.high and input_digest(other.derive(right, old, 0)) == left_digest):
        return None
    return dict(variable.describe(left), right=value)


def _only_appended(left, right):
    """Remove just the new jobs and check that no earlier condition or configuration changed."""
    appended = False
    for parent, key in ((None, "flows"), (None, "actions"), ("lab", "inputs"), ("runtime", "controls")):
        a = left if parent is None else left.get(parent) or {}
        b = right if parent is None else right.get(parent) or {}
        before, after = a.get(key, []), b.get(key, [])
        if len(after) < len(before):
            return False
        if key == "flows":
            by_id = {v["id"]: v for v in after}
            if any(by_id.get(v["id"]) != v for v in before):
                return False
        elif before != after[:len(before)]:
            return False
        if len(after) > len(before):
            appended = True
        a.pop(key, None)
        b.pop(key, None)
    return appended and left == right


def compare(body):
    fields(body, ["left", "right"])
    left, p, a = _side(body["left"], "left")
    right, q, b = _side(body["right"], "right")
    known = bool(p and q)
    verified = left["verifiedInput"] and right["verifiedInput"]
    same_build = a["build"] == b["build"]
    same_start = a["initial"] == b["initial"]
    x, y = (computation_inputs(p), computation_inputs(q)) if known else ({}, {})
    differences = list(_diff(x, y))
    if not same_build:
        differences.append(dict(path="/build", left=a["build"], right=b["build"], change="changed"))
    initial_changes = list(_diff(a["initial"], b["initial"]))
    equal_tables = all({k: v for k, v in node.items() if k != "ports"} ==
                       {k: v for k, v in b["initial"]["nodes"].get(key, {}).items() if k != "ports"}
                       for key, node in a["initial"]["nodes"].items())
    # MTU and link settings are part of the initial state. Recreate the right
    # input from one allowed edit rather than requiring identical physical state.
    variable = None
    if verified and same_build and equal_tables and differences:
        variable = _one_parameter(p, q, left["inputDigest"], right["inputDigest"])
    prefix = 0
    if same_build and same_start:
        for aa, bb in zip(a["events"], b["events"]):
            if aa != bb:
                break
            prefix += 1
    skip = (verified and same_build and same_start and left["capture"] == right["capture"]
            and prefix == len(a["events"]) and 0 < prefix < len(b["events"]) and _only_appended(x, y))
    reply = dict(left=left, right=right, differences=differences, initialDifferences=initial_changes,
                 inputsKnown=known, verifiedInputs=verified,
                 sameBuild=same_build, sameInitial=same_start, singleVariable=variable is not None,
                 variable=variable, commonPrefix=prefix, canSkipPrefix=skip)
    check_size(reply, LIMITS["maxResultBytes"])
    return reply
