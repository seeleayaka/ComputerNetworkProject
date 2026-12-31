"""Protocol contracts. No topology, physical device, registry or runner imports."""
import re
from collections.abc import Mapping
from copy import deepcopy
from types import MappingProxyType

from . import _fields
from .decisions import BadDecision, _result, check_bridge, check_rip


def _hook(name, inputs, outputs, actions):
    return [dict(callback=name, inputs=[*inputs.split(), "now_ms"],
                 outputs=["action", *outputs.split(), "reason"], actions=actions.split())]


DNS_PATTERN = r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$"

_ROLES = {
    "line": {
        "send": _hook("on_encode", "payload", "raw", "send drop"),
        "receive": _hook("on_decode", "raw", "payload", "accept drop"),
    },
    "dns": {
        "initiator": (
            _hook("on_query", "name txid", "raw", "send drop")
            + _hook("on_response", "raw name txid", "address", "accept not_found ignore")
        ),
        "responder": _hook("on_request", "raw answer_ip", "raw", "send ignore"),
    },
    "ethernet": {
        "send": _hook("on_encode", "src dst ether_type payload", "raw", "send drop"),
        "receive": _hook("on_decode", "raw", "src dst ether_type payload", "accept drop"),
    },
    "ppp": {
        "send": _hook("on_encode", "payload", "raw", "send drop"),
        "receive": _hook("on_decode", "raw", "payload", "accept drop"),
    },
    "ipv4": {
        "send": _hook("on_send", "header payload mtu", "packets", "send need_fragment drop"),
        "forward": _hook("on_forward", "ingress header payload route mtu", "packets",
                         "send ttl_exceeded need_fragment drop"),
        "receive": _hook("on_receive", "header payload pieces", "payload", "deliver wait drop"),
    },
    "icmp": {
        "initiator": _hook("on_echo_request", "txid payload", "raw", "send drop"),
        "responder": _hook("on_echo_reply", "raw", "raw", "send drop"),
        "send": _hook("on_error", "type code mtu original", "raw", "send drop"),
        "receive": _hook("on_receive", "type code mtu original", "", "accept ignore"),
    },
    "udp": {
        "send": _hook("on_encode", "src_ip dst_ip src_port dst_port payload", "raw", "send drop"),
        "receive": _hook("on_decode", "src_ip dst_ip raw", "src_port dst_port payload", "accept drop"),
    },
    "arp": {
        "initiator": [
            dict(callback="on_resolve", inputs=["local_ip", "target_ip", "now_ms"],
                 outputs=["action", "reason"], actions=["request", "skip"]),
            dict(callback="on_reply", inputs=["local_ip", "sender_ip", "sender_mac", "now_ms"],
                 outputs=["action", "reason"], actions=["accept", "ignore"], optional=True),
        ],
        "responder": [
            dict(callback="on_request", inputs=["local_ip", "sender_ip", "sender_mac", "now_ms"],
                 outputs=["action", "reason"], actions=["reply", "ignore"]),
        ],
    },
    "bridge": {"forward": [
        dict(callback="on_frame", inputs=["ingress", "frame", "ports", "fdb", "now_ms"],
             outputs=["learn", "outputs", "reason"]),
    ]},
    "rip": {"send": _hook("on_advertise", "egress neighbor_ip routes", "entries", "advertise skip"),
            "receive": [
        dict(callback="on_entry", inputs=["ingress", "neighbor_ip", "entry", "current", "now_ms"],
             outputs=["action", "metric", "reason"], actions=["install", "refresh", "ignore", "invalidate"]),
    ]},
}

# These callbacks already have an adapter in the core. The other roles must
# be advertised by the stack at registration before selecting their programs.
CORE_ROLES = frozenset({("arp", "initiator"), ("arp", "responder"),
                        ("line", "send"), ("line", "receive"),
                        ("bridge", "forward"), ("rip", "receive")})


def protocol_catalog():
    """Return detached metadata suitable for the editor even on an empty canvas."""
    return {"v": 1, "protocols": deepcopy(_ROLES),
            "coreRoles": [f"{p}.{r}" for p, r in sorted(CORE_ROLES)]}


def _specs(protocol, role):
    try:
        return _ROLES[protocol][role]
    except KeyError:
        raise ValueError("未知的协议或角色") from None


def callbacks(protocol, role):
    """External consumers may edit their copy without changing dispatch."""
    return deepcopy(_specs(protocol, role))


def _freeze(value):
    if value is None or type(value) in (str, int, bytes, bool):
        return value
    if isinstance(value, Mapping):
        return MappingProxyType({k: _freeze(v) for k, v in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(map(_freeze, value))
    raise ValueError("协议参数只能包含不可变值和只读快照")


def _route(row):
    if not isinstance(row, Mapping) or not {"prefix", "metric", "via", "port", "direct"} <= row.keys():
        raise ValueError("路由快照缺少字段")
    _fields.prefix(row["prefix"])
    _fields.integer(row["metric"], "metric", 1, 16)
    _fields.identifier(row["port"])
    if type(row["direct"]) is not bool or row["direct"] != (row["via"] is None):
        raise ValueError("路由类型和下一跳不符")
    if row["via"] is not None:
        _fields.ipv4(row["via"])


def _inputs(protocol, values):
    """Validate service boundaries. Internals of a received frame belong to its decoder."""
    for name, value in values.items():
        if name in ("src", "dst"):
            _fields.mac(value)
        elif name in ("src_ip", "dst_ip", "neighbor_ip"):
            _fields.ipv4(value)
        elif name == "answer_ip" and value is not None:
            _fields.ipv4(value)
        elif name == "name":
            if type(value) is not str or len(value) > 63 or not re.fullmatch(DNS_PATTERN, value):
                raise ValueError("域名应为 1 到 63 个字符的小写 ASCII 标签")
        elif name in ("type", "code"):
            _fields.integer(value, name, 0, 255)
        elif name in ("src_port", "dst_port", "ether_type", "txid"):
            _fields.integer(value, name, 0, 65535)
        elif name in ("raw", "payload", "original"):
            if type(value) is not bytes:
                raise ValueError("报文需要 bytes")
        elif name in ("ingress", "egress"):
            _fields.identifier(value)
        elif name == "mtu" and not (protocol == "icmp" and value is None):
            _fields.integer(value, name, 68, 1500)
        elif name == "route":
            _route(value)
        elif name == "routes":
            if not isinstance(value, (list, tuple)):
                raise ValueError("路由表需要行序列")
            for row in value:
                _route(row)
        elif name == "header":
            required = {"src", "dst", "ttl", "protocol", "ident", "len", "df", "mf", "offset", "checksum"}
            if not isinstance(value, Mapping) or not required <= value.keys():
                raise ValueError("IPv4 头缺少字段")
            _fields.ipv4(value["src"])
            _fields.ipv4(value["dst"])
            for field, limit in (("ttl", 255), ("protocol", 255), ("ident", 65535),
                                 ("offset", 8191), ("checksum", 65535)):
                _fields.integer(value[field], field, 0, limit)
            _fields.integer(value["len"], "len", 20, 65535)
            if type(value["mf"]) is not bool or type(value["df"]) is not bool:
                raise ValueError("IPv4 标志位需要布尔值")
        elif name == "pieces":
            if not isinstance(value, (list, tuple)):
                raise ValueError("分片缓冲需要序列")
            for piece in value:
                if (not isinstance(piece, Mapping) or type(piece.get("mf")) is not bool
                        or type(piece.get("payload")) is not bytes):
                    raise ValueError("分片字段无效")
                _fields.integer(piece.get("offset"), "offset", 0, 8191)


def _validate_output(data, spec):
    _result(data, set(spec["outputs"]))
    action = data["action"]
    if type(action) is not str or action not in spec["actions"]:
        raise BadDecision("回调返回了不支持的动作")
    active = action in ("send", "accept", "deliver", "advertise")
    for name in spec["outputs"][1:-1]:
        value = data[name]
        if name in ("entries", "packets"):
            if type(value) is not list or bool(value) != active:
                raise BadDecision("发送时需有内容，其他动作使用空列表")
            if name == "packets":
                if any(type(p) is not bytes or not 20 <= len(p) <= 1500 for p in value):
                    raise BadDecision("需要完整的 IPv4 字节串列表")
            else:
                for row in value:
                    if type(row) is not dict or set(row) != {"prefix", "metric"}:
                        raise BadDecision("RIP 通告条目字段不符")
                    _fields.prefix(row["prefix"])
                    _fields.integer(row["metric"], "metric", 1, 16)
        elif not active:
            if value is not None:
                raise BadDecision("无有效输出时字段应为 None")
        elif name in ("payload", "raw"):
            if type(value) is not bytes or (name == "raw" and not value):
                raise BadDecision("协议字节字段无效")
        elif name in ("src", "dst"):
            _fields.mac(value)
        elif name == "address":
            _fields.ipv4(value)
        else:
            _fields.integer(value, name, 0, 65535)


def check_protocol(program, protocol, role, callback, **inputs):
    """Run a pre-instantiated Python policy on a topology-free input snapshot."""
    spec = next((s for s in _specs(protocol, role) if s["callback"] == callback), None)
    if not spec or inputs.keys() != set(spec["inputs"]):
        raise ValueError("协议入口或输入字段不匹配")
    _fields.integer(inputs["now_ms"], "now_ms", -10_000, 120_000)
    if protocol == "bridge":
        return check_bridge(program, **inputs)
    if (protocol, role) == ("rip", "receive"):
        return check_rip(program, **inputs)
    if protocol == "arp":
        return check_arp(program, callback, inputs["local_ip"],
                         inputs.get("sender_ip", inputs.get("target_ip")), inputs["now_ms"],
                         inputs.get("sender_mac"))
    _inputs(protocol, inputs)
    args = [_freeze(inputs[name]) for name in spec["inputs"]]
    result = getattr(program, callback)(*args)
    try:
        _validate_output(result, spec)
    except (TypeError, ValueError):
        raise BadDecision("协议程序返回了无效动作或字段") from None
    return deepcopy(result)


def check_arp(program, callback: str, local_ip: str, peer_ip: str, now_ms: int,
              sender_mac: str | None = None) -> dict:
    """Exercise one role with just an ARP conversation, including in standalone tests."""
    _fields.ipv4(local_ip)
    _fields.ipv4(peer_ip)
    _fields.integer(now_ms, "now_ms", -10_000, 120_000)
    spec = next((hook for role in _ROLES["arp"].values() for hook in role
                 if hook["callback"] == callback), None)
    if spec is None:
        raise ValueError("未知的 ARP 回调")
    if callback == "on_resolve":
        if sender_mac is not None:
            raise ValueError("尚未解析时没有对方的 MAC")
        result = program.on_resolve(local_ip, peer_ip, now_ms)
    else:
        _fields.mac(sender_mac)
        result = getattr(program, callback)(local_ip, peer_ip, sender_mac, now_ms)
    _result(result, {"action", "reason"})
    if type(result["action"]) is not str or result["action"] not in spec["actions"]:
        raise BadDecision("此 ARP 回调不支持该动作")
    return dict(result)
