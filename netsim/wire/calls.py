"""Lossless callback records. This module never loads a project program."""
from collections.abc import Mapping
from hashlib import sha256
import json
import re
from types import SimpleNamespace

from netsim.api.protocols import check_protocol

from .common import WireError


def computation_inputs(project):
    """Bind a replay to its simulation inputs, independent of canvas layout.

    Observation switches only add evidence. Array order is irrelevant for
    objects resolved by ID, but is significant for simultaneous link actions.
    """
    from .project import Project

    data = Project.model_validate(project).model_dump()
    data.pop("instruments", None)
    data.pop("scenes", None)
    # Author annotations describe the observation, not the simulated input.
    data.pop("objective", None)
    if data["runtime"] is None or data["runtime"] == {"addressing": "legacy"}:
        del data["runtime"]
    # New optional schedule fields must not invalidate historic v1 replays.
    if data.get("lab") is None:
        data.pop("lab", None)
    for item in (*data["flows"], *data["actions"]):
        if item.get("when") is None:
            item.pop("when", None)
    for item in data["flows"]:
        for key in ("sourcePortId", "targetPortId", "dstMac"):
            if item[key] is None:
                item.pop(key)
    for key in ("captureInputs", "captureBuiltins"):
        data["settings"].pop(key, None)
    for key in ("nodes", "links", "flows", "programs"):
        data[key].sort(key=lambda row: row["id"])
    for node in data["nodes"]:
        del node["x"], node["y"]
        if not node["extensionRoles"]:
            del node["extensionRoles"]
        if node["vlan"] is None:
            del node["vlan"]
        node["ports"].sort(key=lambda row: row["id"])
    if data["extensions"]:
        data["extensions"].sort(key=lambda row: row["id"])
        for item in data["extensions"]:
            item["programs"].sort(key=lambda row: row["id"])
    else:
        del data["extensions"]
    if data["protocols"]:
        data["protocols"]["programs"].sort(key=lambda row: row["id"])
    return data


def _digest(data):
    encoded = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return sha256(encoded.encode("utf-8")).hexdigest()


def input_digest(project):
    return _digest(computation_inputs(project))


def annotated_digest(project):
    """Recognize the intermediate v1 release that included study annotations."""
    from .project import Project

    data = computation_inputs(project)
    data["objective"] = Project.model_validate(project).model_dump()["objective"]
    return _digest(data)


def source_digests(project):
    """Pair captured inputs with the exact source bytes, even if an ID is reused."""
    programs = [*project.get("programs", []), *(project.get("protocols") or {}).get("programs", [])]
    programs.extend(p for item in project.get("extensions", []) for p in item["programs"])
    return {p["id"]: sha256(p["source"].encode("utf-8")).hexdigest() for p in programs}


def output(value):
    if type(value) is bytes:
        return value.hex()
    if isinstance(value, (tuple, list)):
        return [output(item) for item in value]
    if isinstance(value, Mapping):
        return {k: output(v) for k, v in value.items()}
    return value


def decode(value, field=None):
    if field in ("raw", "payload", "original"):
        if type(value) is not str or not re.fullmatch(r"(?:[0-9a-fA-F]{2})*", value):
            raise WireError("/protocols/roles", "字节输入要求每字节两位十六进制，不加空格")
        return bytes.fromhex(value)
    if isinstance(value, list):
        return [decode(item) for item in value]
    if isinstance(value, dict):
        return {key: decode(item, key) for key, item in value.items()}
    return value


def recorded_calls(kind, data):
    """Yield cases and their actual outputs. An RIP event holds one call per row."""
    if kind == "PROTOCOL":
        result = dict(action=data["action"], reason=data["reason"], **data["outputs"])
        yield data["protocol"], data["role"], data["callback"], data, result
    elif kind == "SWITCH":
        result = {key: data[key] for key in ("learn", "outputs", "reason")}
        yield "bridge", "forward", "on_frame", data, result
    elif kind == "RIP_RX":
        for row in data["entries"]:
            result = dict(action=row["action"], metric=row.get("decisionMetric"), reason=row["reason"])
            yield "rip", "receive", "on_entry", row, result


def _decoded_result(result):
    # In a drop/ignore decision unused outputs are explicitly null.
    return {k: ([decode(p, "raw") for p in v] if k == "packets" and isinstance(v, list)
                else decode(v, k) if v is not None else None) for k, v in result.items()}


def verify_call(protocol, role, callback, inputs, result):
    """Check input and output types with a constant local response, never the user's code."""
    try:
        fixed = _decoded_result(result)
        verifier = SimpleNamespace(**{callback: lambda *_: fixed})
        check_protocol(verifier, protocol, role, callback, **decode(inputs))
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        raise ValueError("采集的调用输入或结果与协议接口不符") from None


def check_record(event, digests, path):
    if event.kind not in ("PROTOCOL", "SWITCH", "RIP_RX"):
        return
    if event.kind == "RIP_RX":
        for index, row in enumerate(event.data.entries):
            if row.interfaceCost is not None and row.candidate != min(16, row.advertised + row.interfaceCost):
                raise WireError(f"{path}/data/entries/{index}/candidate", "候选度量与收到的通告和接口代价不符")
    if digests is None:
        rows = event.data.entries if event.kind == "RIP_RX" else (event.data,)
        if any(row.inputs is not None or getattr(row, "decisionMetric", None) is not None for row in rows):
            raise WireError(path, "未开启采集的回放不能注入调用输入")
        return
    data = event.data.model_dump(exclude_unset=True)
    for index, (protocol, role, callback, row, result) in enumerate(recorded_calls(event.kind, data)):
        at = path + "/data" + (f"/entries/{index}" if event.kind == "RIP_RX" else "")
        inputs = row.get("inputs")
        builtin = row.get("builtin", False)
        if row["programId"] is None and not builtin:
            if inputs is not None:
                raise WireError(at, "停用的应答角色没有程序调用")
            continue
        if ((not builtin and row["programId"] not in digests) or not inputs or inputs.get("now_ms") != event.tMs
                or event.nodeId is None):
            raise WireError(at, "采集输入缺失或与程序版本、时间不符")
        try:
            verify_call(protocol, role, callback, inputs, result)
        except ValueError as exc:
            raise WireError(at, str(exc)) from None
        if event.kind == "SWITCH":
            frame = inputs["frame"]
            if (event.portId != inputs["ingress"] or data["ingress"] != event.portId
                    or frame["src"] != data["srcMac"] or frame["dst"] != data["dstMac"]
                    or inputs["ports"] != sorted(inputs["ports"])):
                raise WireError(at, "采集输入与交换事件不符")
        if event.kind == "RIP_RX":
            if ("decisionMetric" not in row or event.portId != inputs["ingress"]
                    or data["neighborIp"] != inputs["neighbor_ip"]
                    or inputs["entry"] != dict(prefix=row["prefix"], metric=row["advertised"])
                    or row["candidate"] != min(16, row["advertised"] + 1)):
                raise WireError(at, "采集输入与通告条目不符")
