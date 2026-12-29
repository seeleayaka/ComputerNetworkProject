"""Portable, topology-free Python programs and experimental protocol roles."""
from typing import Literal, NotRequired, TypedDict

from pydantic import Field, PositiveInt, ValidationError

from .common import (
    LIMITS, MAX_SOURCE_BYTES, Id, Model, Text, Version, WireError, check_size, model_error,
)


ProtocolName = Literal["arp", "bridge", "rip", "ethernet", "ppp", "ipv4", "icmp", "udp"]


class ProtocolProgram(Model):
    id: Id
    protocol: ProtocolName
    name: Text
    revision: PositiveInt
    source: str = Field(pattern=r"^[^\r]*$", max_length=MAX_SOURCE_BYTES)


class ArpRoles(TypedDict):
    initiator: Id
    # Absent delegates to the standard stack. Explicit null disables responses.
    responder: NotRequired[Id | None]


class BridgeRoles(TypedDict):
    forward: Id


class PairRoles(TypedDict, total=False):
    send: Id
    receive: Id


class IpRoles(PairRoles, total=False):
    forward: Id


class Roles(TypedDict, total=False):
    arp: ArpRoles
    bridge: BridgeRoles
    rip: PairRoles
    ethernet: PairRoles
    ppp: PairRoles
    udp: PairRoles
    icmp: PairRoles
    ipv4: IpRoles


class ProtocolLibrary(Model):
    format: Literal["python-lab-protocols"]
    version: Version
    programs: list[ProtocolProgram]
    roles: Roles


def check_library(library, *, prefix="", reserved=()):
    versions = {}
    for i, program in enumerate(library.programs):
        path = f"{prefix}/programs/{i}"
        if program.id in versions or program.id in reserved:
            raise WireError(path + "/id", "程序版本 ID 重复")
        if len(program.source.encode()) > MAX_SOURCE_BYTES:
            raise WireError(path + "/source", "源码超过 64 KiB", "LIMIT")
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


def roles_of(project):
    return (project.get("protocols") or {}).get("roles", {})


def effective_bindings(project, node):
    selected = dict(node.get("bindings", {}))
    if mapping := _LEGACY.get(node.get("type")):
        protocol, role = mapping
        if version := roles_of(project).get(protocol, {}).get(role):
            selected[protocol] = version
    return selected
