"""Device factories for the trusted local v1 runner."""
from .lan import Host
from .router import Router
from .services import EXPLICIT, ROLES
from .switch import Switch


def register_devices(registry, settings):
    if hasattr(registry, "support_native"):
        from . import native
        registry.support_native(native)
        registry.support_traffic("ipv4")
    if hasattr(registry, "support_device_roles"):
        registry.support_device_roles()
    if hasattr(registry, "support_dns"):
        registry.support_dns()
    if hasattr(registry, "support_traffic"):
        registry.support_traffic("udp")
        registry.support_traffic("echo")
        registry.support_traffic("extension")
    if EXPLICIT:
        for protocol, role in ROLES:
            registry.support(protocol, role)
    registry.register("host", lambda ctx, bindings: Host(ctx, settings))
    registry.register("switch", Switch)
    registry.register("router", lambda ctx, bindings: Router(ctx, bindings, settings))
