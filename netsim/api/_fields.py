"""v1 primitives shared by the device and policy boundaries (stdlib only)."""

import re
from functools import lru_cache
from ipaddress import IPv4Address, IPv4Network

_RESERVED = frozenset({
    "constructor", "prototype", "toString", "valueOf", "toLocaleString",
    "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
})
_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,31}")
_MAC = re.compile(r"(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}")


def identifier(value: object) -> None:
    if type(value) is not str or not _IDENTIFIER.fullmatch(value) or value in _RESERVED:
        raise ValueError("无效的 v1 标识符")


def mac(value: object) -> None:
    if type(value) is not str or not _MAC.fullmatch(value):
        raise ValueError("MAC 应为六组冒号分隔的十六进制字节")


def ipv4(value: object) -> None:
    if type(value) is not str:
        raise ValueError("IPv4 地址应为点分十进制字符串")
    _valid_ip(value)


# RIP repeats identical addresses and prefixes on every port. Check exact
# types before lookup. Only successful syntax checks, never decisions, persist.
@lru_cache(maxsize=1024)
def _valid_ip(value: str) -> None:
    IPv4Address(value)


def prefix(value: object) -> None:
    if type(value) is not str:
        raise ValueError("prefix 应为 IPv4 网络地址和前缀长度")
    _valid_prefix(value)


@lru_cache(maxsize=1024)
def _valid_prefix(value: str) -> None:
    if str(IPv4Network(value)) != value:
        raise ValueError("prefix 应为 IPv4 网络地址和前缀长度")


def integer(value: object, name: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} 应为 {low} 至 {high} 的整数")
    return value
