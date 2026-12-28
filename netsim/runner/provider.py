"""Explicit, application-owned registration of a trusted device stack package."""
from collections.abc import Callable
from dataclasses import dataclass

from netsim.api import Registry


@dataclass(frozen=True, slots=True)
class RunSettings:
    """Share global protocol timing without disclosing future faults or flows."""

    period_ms: int
    cold_arp: bool
    warmup_ms: int


@dataclass(frozen=True, slots=True)
class StackProvider:
    """Pass an importable top-level register function to a fresh worker."""

    build: str
    register: Callable[[Registry, RunSettings], None]

    def __post_init__(self):
        if not isinstance(self.build, str) or not self.build.strip() or not callable(self.register):
            raise ValueError("协议包需要版本标识和可调用的注册函数")
        if self.build in ("d1-synthetic", "d2-lan-probe"):
            raise ValueError("正式协议包需要不同于样例和联调栈的版本标识")

    def __call__(self, project, bindings):
        from .engine import simulate

        config = project["settings"]
        settings = RunSettings(config["periodMs"], config["coldArp"], config["warmupMs"])
        registry = Registry()
        if self.register(registry, settings) is not None:
            raise TypeError("注册函数应返回 None")
        result = simulate(project, bindings, registry=registry)
        result["build"] = self.build
        return result
