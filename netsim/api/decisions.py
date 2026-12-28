"""Local, synchronous policy calls. No source loading, routing, or frame parsing."""

from collections.abc import Mapping, Sequence
from types import MappingProxyType
from typing import Literal, Protocol, TypedDict, runtime_checkable

from . import _fields

type Frame = Mapping[str, str | int]  # src, dst, ether_type
type RipEntry = Mapping[str, str | int]  # prefix, metric
type Route = Mapping[str, str | int | bool | None]  # prefix, metric, via, port, direct


class BridgeDecision(TypedDict):
    learn: bool
    outputs: list[str]
    reason: str


class RipDecision(TypedDict):
    action: Literal["install", "refresh", "ignore", "invalidate"]
    metric: int | None
    reason: str


@runtime_checkable
class BridgeProgram(Protocol):
    def on_frame(self, ingress: str, frame: Frame, ports: tuple[str, ...],
                 fdb: Mapping[str, str], now_ms: int) -> BridgeDecision: ...


@runtime_checkable
class RipProgram(Protocol):
    def on_entry(self, ingress: str, neighbor_ip: str, entry: RipEntry,
                 current: Route | None, now_ms: int) -> RipDecision: ...


class BadDecision(ValueError):
    """The callback returned normally but its result cannot be committed."""

    code = "BAD_DECISION"


def _shape(data: object, keys: set[str]) -> None:
    if not isinstance(data, Mapping) or set(data) != keys:
        raise ValueError(f"输入快照必须恰含 {', '.join(sorted(keys))}")


def _result(data: object, keys: set[str]) -> None:
    if type(data) is not dict or data.keys() != keys:
        raise BadDecision(f"必须返回恰含 {', '.join(sorted(keys))} 的字典")
    if type(data["reason"]) is not str or not data["reason"].strip():
        raise BadDecision("reason 必须是非空解释文字")


def check_bridge(program: BridgeProgram, ingress: str, frame: Frame, ports: Sequence[str],
                 fdb: Mapping[str, str], now_ms: int) -> BridgeDecision:
    """Invoke one already-instantiated bridge policy with detached, read-only inputs."""
    _fields.identifier(ingress)
    _fields.integer(now_ms, "now_ms", -10_000, 120_000)
    _shape(frame, {"src", "dst", "ether_type"})
    _fields.mac(frame["src"])
    _fields.mac(frame["dst"])
    _fields.integer(frame["ether_type"], "ether_type", 0, 0xFFFF)
    if not isinstance(ports, (list, tuple)) or not isinstance(fdb, Mapping):
        raise ValueError("ports 应为端口列表或元组，fdb 应为映射")
    for port in ports:
        _fields.identifier(port)
    if len(set(ports)) != len(ports) or ingress not in ports:
        raise ValueError("ports 必须包含在线入口且不能重复")
    for address, port in fdb.items():
        _fields.mac(address)
        if port not in ports:
            raise ValueError("fdb 指向未知或离线端口")
    online = tuple(sorted(ports))
    decision = program.on_frame(
        ingress, MappingProxyType(dict(frame)), online, MappingProxyType(dict(fdb)), now_ms
    )
    _result(decision, {"learn", "outputs", "reason"})
    outputs = decision["outputs"]
    if type(decision["learn"]) is not bool or type(outputs) is not list:
        raise BadDecision("learn 应为布尔值，outputs 应为列表")
    if any(type(p) is not str or p == ingress or p not in online for p in outputs):
        raise BadDecision("outputs 只能指定入口以外的本机在线端口")
    if len(set(outputs)) != len(outputs):
        raise BadDecision("outputs 不能重复")
    return BridgeDecision(learn=decision["learn"], outputs=outputs.copy(), reason=decision["reason"])


def check_rip(program: RipProgram, ingress: str, neighbor_ip: str, entry: RipEntry,
              current: Route | None, now_ms: int) -> RipDecision:
    """Validate one advertisement and the local action without changing a route."""
    _fields.identifier(ingress)
    _fields.integer(now_ms, "now_ms", -10_000, 120_000)
    _fields.ipv4(neighbor_ip)
    _shape(entry, {"prefix", "metric"})
    _fields.prefix(entry["prefix"])
    advertised = _fields.integer(entry["metric"], "entry.metric", 1, 16)
    if current is not None:
        _shape(current, {"prefix", "metric", "via", "port", "direct"})
        if current["prefix"] != entry["prefix"] or type(current["direct"]) is not bool:
            raise ValueError("current 需要对应通告前缀，direct 必须是布尔值")
        _fields.integer(current["metric"], "current.metric", 1, 16)
        _fields.identifier(current["port"])
        if current["direct"]:
            if current["via"] is not None:
                raise ValueError("直连路由的 via 应为空")
        else:
            _fields.ipv4(current["via"])
        current = MappingProxyType(dict(current))
    entry = MappingProxyType(dict(entry))
    decision = program.on_entry(ingress, neighbor_ip, entry, current, now_ms)
    _result(decision, {"action", "metric", "reason"})
    action, metric = decision["action"], decision["metric"]
    if type(action) is not str or action not in ("install", "ignore", "refresh", "invalidate"):
        raise BadDecision("未知 RIP 动作")
    if action != "ignore" and current is not None and current["direct"]:
        raise BadDecision("不得修改直连路由")
    if action == "install" and (type(metric) is not int or not 1 <= metric <= 15):
        raise BadDecision("install 的 metric 应为 1 至 15 的整数")
    if action == "invalidate" and (type(metric) is not int or metric != 16):
        raise BadDecision("invalidate 的 metric 应为整数 16")
    if action in ("ignore", "refresh") and metric is not None:
        raise BadDecision("ignore 和 refresh 的 metric 应为 None")
    if action in ("refresh", "invalidate"):
        if (current is None or current["via"] != neighbor_ip
                or current["port"] != ingress or current["metric"] == 16):
            raise BadDecision("只能刷新或撤销本入口、本邻居的当前有效路由")
        if action == "refresh" and current["metric"] != advertised + 1:
            raise BadDecision("refresh 要求通告加一后与当前有效度量相同")
    return RipDecision(action=action, metric=metric, reason=decision["reason"])
