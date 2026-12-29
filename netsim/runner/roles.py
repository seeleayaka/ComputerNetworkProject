"""Adapt protocol decisions at a local service boundary, before link transport."""
from dataclasses import dataclass
import re

from netsim.api.protocols import CORE_ROLES
from netsim.wire import WireError
from netsim.wire.library import roles_of

from . import probe_frames as wire
from .programs import LocalPrograms


def require_support(project, registry):
    for protocol, roles in roles_of(project).items():
        for role in roles:
            if (protocol, role) not in CORE_ROLES and not registry.supports(protocol, role):
                raise WireError(f"/protocols/roles/{protocol}/{role}",
                                f"本次协议栈未接入 {protocol}.{role}，不能使用所选程序")


def output(value):
    if type(value) is bytes:
        return value.hex()
    if type(value) is list:
        return [output(item) for item in value]
    if type(value) is dict:
        return {k: output(v) for k, v in value.items()}
    return value


def _decode(value, field=None):
    if field in ("raw", "payload", "original"):
        if type(value) is not str or not re.fullmatch(r"(?:[0-9a-fA-F]{2})*", value):
            raise WireError("/protocols/roles", "字节输入要求每字节两位十六进制，不加空格")
        return bytes.fromhex(value)
    if isinstance(value, list):
        return [_decode(item) for item in value]
    if isinstance(value, dict):
        return {key: _decode(item, key) for key, item in value.items()}
    return value


def trial(payload):
    """A single checked callback, no synthetic device, clock or topology."""
    programs = LocalPrograms(payload["protocols"])
    case = payload["case"]
    protocol, role, callback = case["protocol"], case["role"], case["callback"]
    try:
        result = programs.invoke(protocol, role, callback, **_decode(case["inputs"]))
    except (ValueError, TypeError) as exc:
        from .programs import program_failure
        if program_failure(exc) is not None or isinstance(exc, WireError):
            raise
        raise WireError("/protocols/roles", "测试输入值与回调约定不符") from None
    return dict(protocol=protocol, role=role, callback=callback,
                programId=programs.roles[protocol][role], result=output(result))


def decision_data(programs, protocol, role, callback, result):

    return dict(protocol=protocol, role=role, callback=callback, programId=programs.roles[protocol][role],
                action=result["action"], reason=result["reason"],
                outputs={k: output(v) for k, v in result.items() if k not in ("action", "reason")})


@dataclass
class PendingRequest:
    """The v1 stack declares an ARP intent immediately before submitting bytes.

    Wait for that frame to run the sender. A declined request must never appear
    as sent, and an unrelated frame must never be suppressed on its behalf.
    """
    fields: dict

    def check(self, port, raw):
        frame = wire.read_ethernet(raw)
        if (port.medium != "ethernet" or not port.mac or frame.src != port.mac.lower()
                or frame.ether_type != wire.ARP or frame.dst != wire.BROADCAST
                or wire.read_arp(frame) != ("request", port.ip, self.fields["targetIp"])):
            raise ValueError("ARP 请求与实际提交的帧不符")


def accept_arp(ctx, port, raw):
    """Inspect only validated local ARP messages. Pass other traffic to the stack."""
    if port.medium != "ethernet" or not port.ip or not port.mac or raw[12:14] != b"\x08\x06":
        return True
    try:
        frame = wire.read_ethernet(raw)
        op, sender, target = wire.read_arp(frame)
    except wire.FrameError:
        return True  # Let the standard decoder report the precise frame error.
    if target != port.ip or (frame.dst != port.mac.lower()
                             and not (op == "request" and frame.dst == wire.BROADCAST)):
        return True
    role, method = ("responder", "on_request") if op == "request" else ("initiator", "on_reply")
    decision = ctx.decide("arp", role, method, local_ip=port.ip, sender_ip=sender, sender_mac=frame.src)
    if decision is None or decision["action"] != "ignore":
        return True
    ctx.emit("ARP", dict(op=op, targetIp=target, portId=port.id, outcome="ignored"))
    return False
