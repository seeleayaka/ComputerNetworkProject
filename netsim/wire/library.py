"""Portable, topology-free Python programs and experimental protocol roles."""
from typing import Literal, NotRequired, TypedDict

from pydantic import Field, PositiveInt, ValidationError
from .extensions import interface

from .lab import selected as participates
from .runtime import options
from .common import (
    LIMITS, MAX_SOURCE_BYTES, Id, Model, Text, Version, WireError, check_size, model_error,
)


ProtocolName = Literal["arp", "bridge", "rip", "ethernet", "ppp", "ipv4", "icmp", "udp", "line", "dns"]


class ProtocolProgram(Model):
    id: Id
    protocol: ProtocolName
    name: Text
    revision: PositiveInt
    source: str = Field(pattern=r"^[^\r]*$", max_length=MAX_SOURCE_BYTES)


class ArpRoles(TypedDict, total=False):
    initiator: Id
    # Absent delegates to the standard stack. Explicit null disables responses.
    responder: NotRequired[Id | None]


class DnsRoles(TypedDict, total=False):
    initiator: Id
    responder: Id


class BridgeRoles(TypedDict):
    forward: Id


class PairRoles(TypedDict, total=False):
    send: Id
    receive: Id


class IcmpRoles(PairRoles, DnsRoles, total=False):
    pass


class IpRoles(PairRoles, total=False):
    forward: Id


class Roles(TypedDict, total=False):
    line: PairRoles
    dns: DnsRoles
    arp: ArpRoles
    bridge: BridgeRoles
    rip: PairRoles
    ethernet: PairRoles
    ppp: PairRoles
    udp: PairRoles
    icmp: IcmpRoles
    ipv4: IpRoles


# A device can *disable* any of its services. The reusable protocol library
# has no such device configuration, and keeps its original ARP null meaning.
class DeviceEndpoints(TypedDict, total=False):
    initiator: Id | None
    responder: Id | None


class DeviceBridge(TypedDict, total=False):
    forward: Id | None


class DevicePair(TypedDict, total=False):
    send: Id | None
    receive: Id | None


class DeviceIcmp(DevicePair, DeviceEndpoints, total=False):
    pass


class DeviceIp(DevicePair, total=False):
    forward: Id | None


class DeviceRoles(TypedDict, total=False):
    line: DevicePair
    dns: DeviceEndpoints
    arp: DeviceEndpoints
    bridge: DeviceBridge
    rip: DevicePair
    ethernet: DevicePair
    ppp: DevicePair
    udp: DevicePair
    icmp: DeviceIcmp
    ipv4: DeviceIp


_PAIR = ("send", "receive")
_LAN = {"line": _PAIR, "ethernet": _PAIR, "arp": ("initiator", "responder"), "udp": _PAIR}
DEVICE_ROLES = {
    "host": {**_LAN, "ipv4": _PAIR, "icmp": ("receive", "initiator", "responder"), "dns": ("initiator", "responder")},
    "switch": {"line": _PAIR, "ethernet": _PAIR, "bridge": ("forward",)},
    "router": {**_LAN, "ipv4": ("send", "forward", "receive"),
               "icmp": _PAIR, "ppp": _PAIR, "rip": _PAIR},
}


def check_arp_roles(roles, prefix):
    arp = roles.get("arp")
    if arp is not None and "initiator" not in arp and not arp.get("responder"):
        raise WireError(prefix + "/arp", "ARP 需选择发起程序或应答程序")


class ProtocolLibrary(Model):
    format: Literal["python-lab-protocols"]
    version: Version
    programs: list[ProtocolProgram]
    roles: Roles


def check_library(library, *, prefix="", reserved=()):
    check_arp_roles(library.roles, prefix + "/roles")
    versions = {}
    for i, program in enumerate(library.programs):
        path = f"{prefix}/programs/{i}"
        if program.id in versions or program.id in reserved:
            raise WireError(path + "/id", "程序版本 ID 重复")
        if len(program.source.encode()) > MAX_SOURCE_BYTES:
            raise WireError(path + "/source", "源码超过 64 KiB", "LIMIT")
        interface(program.source, path + "/source")
        versions[program.id] = program.protocol
    for protocol, roles in library.roles.items():
        for role, version in roles.items():
            if version is not None and versions.get(version) != protocol:
                raise WireError(f"{prefix}/roles/{protocol}/{role}", "程序不存在或协议不匹配")


def validate_library(data):
    check_size(data, LIMITS["maxInputBytes"])
    try:
        library = ProtocolLibrary.model_validate(data)
    except ValidationError as exc:
        raise model_error(exc) from None
    check_library(library)
    return library


# The legacy device API consumes only these two decisions. Keep this projection
# internal. A library and its programs never name a physical device or port.
_LEGACY = {"switch": ("bridge", "forward"), "router": ("rip", "receive")}
# These callbacks always use a selected program; there is no built-in fallback.
PROGRAM_ROLES = frozenset(_LEGACY.values())


def roles_of(project):
    return {p: roles for p, roles in (project.get("protocols") or {}).get("roles", {}).items()
            if participates(project, p)}


def device_roles(project):
    """Canonical sparse snapshot. Absence inherits, an explicit null stops."""
    snapshot = {}
    for node in project["nodes"]:
        overrides = {p: dict(roles) for p, roles in node.get("protocolRoles", {}).items()
                     if roles and participates(project, p)}
        if overrides:
            snapshot[node["id"]] = overrides
    return snapshot


def overlay_roles(defaults, overrides):
    """Keep the experiment defaults immutable even for devices of the same type."""
    merged = {p: dict(roles) for p, roles in defaults.items()}
    for protocol, roles in overrides.items():
        if roles:
            merged.setdefault(protocol, {}).update(roles)
    return merged


def active_roles(project, node):
    return overlay_roles(roles_of(project), {k: v for k, v in node.get("protocolRoles", {}).items()
                                             if participates(project, k)})


def effective_bindings(project, node):
    selected = {k: v for k, v in node.get("bindings", {}).items() if participates(project, k)}
    if mapping := _LEGACY.get(node.get("type")):
        protocol, role = mapping
        choices = active_roles(project, node).get(protocol, {})
        if role in choices:
            if choices[role] is None:
                selected.pop(protocol, None)
            else:
                selected[protocol] = choices[role]
    if not options(project, node["id"]).get("rip", {}).get("enabled", True):
        selected.pop("rip", None)
    return selected
