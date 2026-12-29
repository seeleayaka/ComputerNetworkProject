"""Device factories for the trusted local v1 runner."""
from .lan import Host
from .switch import Switch


def register_devices(registry, settings):
    registry.register("host", lambda ctx, bindings: Host(ctx, settings))
    registry.register("switch", Switch)
