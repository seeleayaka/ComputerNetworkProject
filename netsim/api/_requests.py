"""Shared validation of stack requests in the test and live contexts."""

import json
from collections.abc import Callable, Mapping
from typing import get_args

from .devices import EventKind, Port


def timer_key(key: str) -> None:
    if type(key) is not str or not key.strip():
        raise ValueError("定时器键不能为空")


def copy_event(node_id: str, port: Callable[[object], Port],
               kind: EventKind, data: Mapping[str, object]) -> dict:
    if kind not in get_args(EventKind) or not isinstance(data, Mapping):
        raise ValueError("仅允许协议观测事件及数据映射")
    metadata = {
        "seq", "tMs", "kind", "nodeId", "traceId", "parentSeq", "causeSeq", "relatedSeq",
        "programId", "inputs", "decisionMetric"
    }
    if metadata & data.keys():
        raise ValueError("事件归属和时序由 runner 填写")
    if kind == "RIP_RX":
        entries = data.get("entries")
        if type(entries) is not list or any(type(e) is not dict or metadata & e.keys() for e in entries):
            raise ValueError("RIP_RX 需传入条目列表，每项 programId 由 runner 填写")
    for field in ("portId", "ingress", "egress"):
        if field in data:
            port(data[field])
    if kind == "SWITCH":
        outputs = data.get("outputs")
        if type(outputs) is not list:
            raise ValueError("SWITCH 需要输出端口列表")
        for output in outputs:
            port(output)
    local = {f"/nodes/{node_id}/{table}" for table in ("fdb", "arp", "routes", "reassembly")}
    changes = data.get("patch", [])
    if type(changes) is not list:
        raise ValueError("patch 应为按序替换列表")
    for change in changes:
        if (type(change) is not dict or set(change) != {"path", "value"}
                or change["path"] not in local or type(change["value"]) is not list):
            raise ValueError("patch 仅可替换本机协议表")
    return json.loads(json.dumps(dict(data), allow_nan=False))
