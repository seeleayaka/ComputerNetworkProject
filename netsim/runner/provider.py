"""Explicit, application-owned registration of a trusted device stack package."""
from collections.abc import Callable
from dataclasses import dataclass
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sys

from netsim.api import Registry
from netsim.wire import WireError

_ENTRY = Path(__file__).resolve().parents[2] / "protocols" / "__init__.py"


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


def _register_local(registry, settings):
    """Load the application-owned package in the worker, never via a project path."""
    spec = spec_from_file_location("protocols", _ENTRY)
    if spec is None or spec.loader is None or not _ENTRY.is_file():
        raise WireError(None, "本机未装入 C 组协议包", "INTERNAL")
    module = module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        raise WireError(None, "本机协议包导入失败，请检查依赖", "INTERNAL") from None
    register = getattr(module, "register_devices", None)
    if not callable(register):
        raise WireError(None, "协议包需提供 register_devices 注册函数", "INTERNAL")
    try:
        return register(registry, settings)
    except Exception:
        raise WireError(None, "协议包注册失败，请检查设备类型与工厂签名", "INTERNAL") from None


def local_provider() -> StackProvider:
    """Check for the entry point without importing the package in the parent."""
    if not _ENTRY.is_file():
        raise WireError(None, "本机未装入 C 组协议包，可先用 check 检查工程", "INTERNAL")
    return StackProvider("protocols-v1", _register_local)
