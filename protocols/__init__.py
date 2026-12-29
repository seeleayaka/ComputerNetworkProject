"""Device factories for the trusted local v1 runner."""
from .lan import Host
from .router import Router
from .switch import Switch


def register_devices(registry, settings):
    registry.register("host", lambda ctx, bindings: Host(ctx, settings))
    registry.register("switch", Switch)
    registry.register("router", lambda ctx, bindings: Router(ctx, bindings, settings))
