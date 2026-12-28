"""v1 primitives shared by the device and policy boundaries (stdlib only)."""

import re
from ipaddress import IPv4Address, IPv4Network


def identifier(value: object) -> None:
    reserved = {
        "constructor", "prototype", "toString", "valueOf", "toLocaleString",
        "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
    }
    if (type(value) is not str or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,31}", value)
            or value in reserved):
        raise ValueError("无效的 v1 标识符")


def mac(value: object) -> None:
    if type(value) is not str or not re.fullmatch(r"(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}", value):
        raise ValueError("MAC 应为六组冒号分隔的十六进制字节")


def ipv4(value: object) -> None:
    if type(value) is not str:
        raise ValueError("IPv4 地址应为点分十进制字符串")
    IPv4Address(value)


def prefix(value: object) -> None:
    if type(value) is not str or str(IPv4Network(value)) != value:
        raise ValueError("prefix 应为 IPv4 网络地址和前缀长度")


def integer(value: object, name: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} 应为 {low} 至 {high} 的整数")
    return value
