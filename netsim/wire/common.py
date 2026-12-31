"""Shared v1 primitives and the public, bounded error surface."""

import json
import math
import re
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError

LIMITS = {
    "maxNodes": 32,
    "maxLinks": 48,
    "maxPackets": 60,
    "maxTasks": 100_000,
    "maxEvents": 50_000,
    "maxInputBytes": 1 << 20,
    "maxResultBytes": 16 << 20,
    "timeoutMs": 15_000,
}
MAX_SOURCE_BYTES = 64 << 10
ID_PATTERN = r"[A-Za-z][A-Za-z0-9_-]{0,31}"
RESERVED = (
    "constructor", "prototype", "toString", "valueOf", "toLocaleString",
    "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
)


class WireError(ValueError):
    def __init__(self, path: str | None, message: str, code="INVALID_PROJECT", nodeId=None):
        self.path = path
        self.message = message
        self.code = code
        self.nodeId = nodeId
        super().__init__(f"{path} {message}" if path else message)


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise WireError(None, "JSON 包含重复键")
        result[key] = value
    return result


def _finite(number):
    value = float(number)
    if not math.isfinite(value):
        raise WireError(None, "JSON 数值必须有限")
    return value


def loads_json(text: str) -> dict:
    """Parse before model validation so duplicate keys cannot be overwritten."""
    try:
        data = json.loads(text, object_pairs_hook=_unique, parse_constant=_finite, parse_float=_finite)
    except WireError:
        raise
    except (TypeError, ValueError, RecursionError):
        raise WireError(None, "JSON 格式无效") from None
    if not isinstance(data, dict):
        raise WireError(None, "顶层必须是对象")
    return data


def check_size(data: dict, limit: int) -> int:
    # The transport also checks the exact frame size, including whitespace.
    try:
        size = len(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    except (TypeError, ValueError, RecursionError):
        raise WireError(None, "需要有效的 UTF-8 JSON") from None
    if size > limit:
        raise WireError(None, f"消息超过 {limit} 字节", "LIMIT")
    return size


def model_error(error: ValidationError, *, message=False) -> WireError:
    """Do not include raw inputs, tokens or user source from a ValidationError."""
    first = error.errors(include_input=False, include_url=False)[0]
    loc = list(first["loc"])
    if message:
        # Only known input pointers can be returned to the editor in run.error.
        prefix = loc[:3]
        loc = loc[3:] if prefix in (["run.start", "payload", "project"],
                                    ["protocol.chain", "payload", "experiment"]) else []
    if first["type"] == "extra_forbidden" and loc:
        loc.pop()  # The unknown name may itself contain private data.
    path = ""
    for part in loc:
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", str(part)):
            break
        path += f"/{part}"
    if first["type"] == "too_long":
        # Use the schema's limit even when a project is nested in a snapshot or record.
        # Only expose the numeric bound, never the input or the validation context.
        limit = first.get("ctx", {}).get("max_length")
        target = {"nodes": "设备", "links": "链路", "plans": "编排", "assignments": "角色分配",
                  "values": "分组"}.get(path.rsplit("/", 1)[-1])
        if target and type(limit) is int:
            return WireError(path, f"{target}数量超过上限 {limit}，请减少数量或拆分实验", "LIMIT")
    if (first["type"] == "too_long" and path.endswith(("/inputs", "/flows"))
            or first["type"] == "less_than_equal" and re.search(r"/inputs/[0-9]+/count$", path)):
        return WireError(path, "一轮主动输入最多 60 次，请减少次数或分轮实验", "LIMIT")
    if first["type"] == "too_long" and path.endswith(("/controls", "/actions")):
        return WireError(path, "一组操作最多 512 项，请减少操作或拆分编排", "LIMIT")
    if first["type"] == "less_than_equal" and path.endswith("/lab/endMs"):
        return WireError(path, "实验截止时间最多 90000 ms，请缩短观察窗口", "LIMIT")
    if first["type"] == "string_too_long" and path.endswith("/source"):
        return WireError(path, "源码超过 64 KiB", "LIMIT")
    reason = {
        "missing": "缺少必填字段",
        "extra_forbidden": "存在未知字段",
        "bool_type": "需要布尔值",
        "int_type": "需要整数",
    }.get(first["type"], "字段类型、范围或格式无效")
    return WireError(path or None, reason)


class Model(BaseModel):
    model_config = ConfigDict(
        strict=True, extra="forbid", allow_inf_nan=False, hide_input_in_errors=True, serialize_by_alias=True
    )


def _identifier(value: str) -> str:
    if value in RESERVED:
        raise ValueError("保留标识符")
    return value


type Id = Annotated[
    str,
    Field(pattern=f"^{ID_PATTERN}$", json_schema_extra={"not": {"enum": list(RESERVED)}}),
    AfterValidator(_identifier),
]
type Text = Annotated[str, Field(min_length=1)]
type Version = Annotated[int, Field(ge=1, le=1)]
type Mac = Annotated[str, Field(pattern=r"^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")]
_OCTET = r"(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])"
_IP = rf"(?:{_OCTET}\.){{3}}{_OCTET}"
type IPv4 = Annotated[str, Field(pattern=f"^{_IP}$")]
type Prefix = Annotated[str, Field(pattern=rf"^{_IP}/(?:[0-9]|[12][0-9]|3[0-2])$")]
