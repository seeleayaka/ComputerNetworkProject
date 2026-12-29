"""Protocol contracts. No topology, physical device, registry or runner imports."""
from collections.abc import Mapping
from copy import deepcopy
from types import MappingProxyType

from . import _fields
from .decisions import BadDecision, _result, check_bridge, check_rip


def _hook(name, inputs, outputs, actions):
    return [dict(callback=name, inputs=[*inputs.split(), "now_ms"],
                 outputs=["action", *outputs.split(), "reason"], actions=actions.split())]


_ROLES = {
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
                        ("bridge", "forward"), ("rip", "receive")})


def protocol_catalog():
    """Return detached metadata suitable for the editor even on an empty canvas."""
    return {"v": 1, "protocols": deepcopy(_ROLES),
            "coreRoles": [f"{p}.{r}" for p, r in sorted(CORE_ROLES)]}


def callbacks(protocol, role):
    try:
        return deepcopy(_ROLES[protocol][role])
    except KeyError:
        raise ValueError("未知的协议或角色") from None


def _freeze(value):
    if isinstance(value, Mapping):
        return MappingProxyType({k: _freeze(v) for k, v in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(map(_freeze, value))
    if value is None or type(value) in (str, int, bytes, bool):
        return value
    raise ValueError("协议参数只能包含不可变值和只读快照")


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
        else:
            _fields.integer(value, name, 0, 65535)


def check_protocol(program, protocol, role, callback, **inputs):
    """Run a pre-instantiated Python policy on a topology-free input snapshot."""
    spec = next((s for s in callbacks(protocol, role) if s["callback"] == callback), None)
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
