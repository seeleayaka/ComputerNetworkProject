"""Bounded, topology-free protocol composition inside the trusted local worker."""
import json

from netsim.wire import LIMITS, WireError
from netsim.wire.calls import decode
from netsim.wire.experiment import map_inputs
from netsim.wire.packets import header

from .programs import LocalPrograms, WorkerError, program_failure
from .roles import trial


class _Blocked(Exception):
    def __init__(self, ref):
        self.ref = ref


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()


def _ipv4(raw, view):
    # Interpret the actual bytes delivered by the previous layer. This adapter
    # never rebuilds a header from a recipe or repairs an invalid checksum.
    fields = header(raw)
    if view == "ipv4Header":
        return fields
    payload = raw[20:fields["len"]].hex()
    if view == "ipv4Piece":
        return dict(offset=fields["offset"], mf=fields["mf"], payload=payload)
    return payload


def _resolve(ref, results):
    result = results[ref.source]
    value = None if result is None else result.get(ref.field)
    if value is None:
        raise _Blocked(ref)
    if ref.index is not None:
        if not isinstance(value, list) or ref.index >= len(value):
            raise _Blocked(ref)
        value = value[ref.index]
    if ref.view == "value":
        return value
    raw = decode(value, "raw")
    if ref.view == "byteLength":
        return len(raw)
    if ref.view == "ipv4Length":
        return 20 + len(raw)
    return _ipv4(raw, ref.view)


def _inputs(values, results, path):
    remaining = LIMITS["maxInputBytes"]

    def resolve(ref):
        nonlocal remaining
        value = _resolve(ref, results)
        remaining -= len(_json(value))
        if remaining < 0:
            raise WireError(None, "步骤引用展开后超过 1 MiB", "LIMIT")
        return value

    inputs = {}
    for field, value in values.items():
        try:
            inputs[field] = map_inputs(value, resolve)
        except WireError as exc:
            raise WireError(path + "/" + field, exc.message, exc.code) from None
    if len(_json(inputs)) > LIMITS["maxInputBytes"]:
        raise WireError(path, "步骤输入超过 1 MiB", "LIMIT")
    return inputs


def chain(payload):
    """The request and reference graph are validated before the worker starts."""
    experiment = payload["experiment"]
    library = experiment["protocols"]
    instances, results, rows = {}, {}, []
    total = 0
    for i, step in enumerate(experiment["steps"]):
        case = step["case"]
        protocol, role = case["protocol"], case["role"]
        row = dict(id=step["id"], protocol=protocol, role=role, callback=case["callback"],
                   programId=library["roles"][protocol][role], inputs=None, result=None,
                   blockedBy=None, blockedField=None, differences=None)
        path = f"/steps/{i}/case/inputs"
        try:
            inputs = _inputs(case["inputs"], results, path)
        except _Blocked as exc:
            row.update(status="blocked", blockedBy=exc.ref.source, blockedField=exc.ref.field)
        else:
            scope = step.get("instance")
            if scope not in instances:
                instances[scope] = LocalPrograms(library, shared=scope is not None, scope=scope)
            try:
                answer = trial(dict(case=dict(case, inputs=inputs)), programs=instances[scope])
            except WireError as exc:
                raise WireError(path, exc.message, exc.code) from None
            except Exception as exc:
                failure = exc if isinstance(exc, WorkerError) else program_failure(exc)
                if failure is None:
                    raise
                details = dict(failure.payload)
                details["message"] = f"第 {i + 1} 步（{step['id']}）{details['message']}"[:512]
                raise WorkerError(**details) from None
            result = answer["result"]
            if result is not None and answer.get("observations"):
                row["observations"] = answer["observations"]
            row.update(status="completed" if result is not None else "skipped", inputs=inputs, result=result)
            if result is not None and step.get("expect") is not None:
                row["differences"] = sorted(k for k, v in step["expect"].items() if _json(result[k]) != _json(v))
        total += len(_json(row))
        if total > LIMITS["maxResultBytes"]:
            raise WireError(f"/steps/{i}", "组合结果超过 16 MiB", "LIMIT")
        rows.append(row)
        results[step["id"]] = row["result"]
    return dict(steps=rows)
