"""Opt-in network configuration. Absent runtime keeps the v1 addressing policy."""
from typing import Annotated, Literal, TypedDict

from pydantic import Field

from .common import Id, WireError


class Routing(TypedDict, total=False):
    enabled: bool
    periodMs: Annotated[int, Field(ge=1000, le=4000)]
    interfaces: dict[Id, Literal["active", "passive", "off"]]


class Resolution(TypedDict, total=False):
    timeoutMs: Annotated[int, Field(ge=1, le=10_000)]
    ageMs: Annotated[int, Field(ge=1, le=120_000)]


class DeviceOptions(TypedDict, total=False):
    rip: Routing
    arp: Resolution


class Runtime(TypedDict, total=False):
    addressing: Literal["explicit", "legacy"]
    devices: dict[Id, DeviceOptions]


def options(project, node):
    return (project.get("runtime") or {}).get("devices", {}).get(node, {})


def explicit(project):
    return project.runtime is not None and project.runtime.get("addressing", "explicit") == "explicit"


def check_runtime(project, nodes, ports):
    if project.runtime is None:
        return
    for key, device in project.runtime.get("devices", {}).items():
        path = f"/runtime/devices/{key}"
        if key not in nodes:
            raise WireError(path, "配置引用的设备不存在", nodeId=key)
        if "arp" in device and nodes[key].type == "switch":
            raise WireError(path + "/arp", "二层交换机没有 ARP 服务", nodeId=key)
        if "rip" not in device:
            continue
        if nodes[key].type != "router":
            raise WireError(path + "/rip", "RIP 需要路由器", nodeId=key)
        for pid in device["rip"].get("interfaces", {}):
            if pid not in ports[key] or ports[key][pid].medium != "ppp":
                raise WireError(f"{path}/rip/interfaces/{pid}", "RIP 收发需要已有 PPP 接口", nodeId=key)
    if not explicit(project):
        return
    if not project.settings["coldArp"]:
        raise WireError("/settings/coldArp", "显式网络以空缓存开始，请用真实 ARP 或业务输入预热")
    if not project.lab:
        raise WireError("/lab", "显式网络运行前请选择参与协议和截止时间")
    slots = {}
    for i, action in enumerate(project.actions):
        if action.when:
            continue
        key = action.linkId, action.tMs
        if slots.setdefault(key, action.up) != action.up:
            raise WireError(f"/actions/{i}/up", "同一时刻不能对同一链路安排相反动作")
