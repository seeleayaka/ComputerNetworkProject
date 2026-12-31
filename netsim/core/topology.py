"""Resolve v1 wiring and addresses before loading any device or user program."""

from bisect import bisect_right
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv4Network, collapse_addresses
from itertools import count

from netsim.api import Port
from netsim.wire import WireError, validate_project
from netsim.wire.project import Port as PortSpec
from netsim.wire.project import Project
from netsim.wire.runtime import explicit

type _Key = tuple[str, str]


@dataclass(slots=True)
class _Interface:
    node: str
    kind: str
    spec: PortSpec
    path: str
    up: bool = False

    def error(self, field: str, message: str) -> WireError:
        return WireError(f"{self.path}/{field}", message, nodeId=self.node)


def _domains(project: Project, ports: dict[_Key, _Interface]) -> list[list[_Interface]]:
    """A switch joins all its ports. Each router interface ends a domain."""
    parent = {}

    def root(key):
        if ports[key].kind == "switch":
            key = (key[0], "")
        parent.setdefault(key, key)
        while key != parent[key]:
            parent[key] = parent[parent[key]]
            key = parent[key]
        return key

    # A down cable can come up later, so it also fixes the physical topology.
    for i, link in enumerate(project.links):
        a, b = (link.a.nodeId, link.a.portId), (link.b.nodeId, link.b.portId)
        ports[a].up = ports[b].up = link.up
        left, right = root(a), root(b)
        if left == right:
            raise WireError(f"/links/{i}", "连线形成二层环路")
        parent[left] = right

    if project.lab and project.lab.layer in ("physical", "link"):
        # The cable state and MAC identities still exist. IP networks do not.
        for end in ports.values():
            end.spec.ip = end.spec.bits = end.spec.gateway = None
        return []
    domains = {}
    for key, end in ports.items():
        if end.kind != "switch":
            domains.setdefault(root(key), []).append(end)
    for members in domains.values():
        # Stable ordering within each role, with the gateway allocated first.
        members.sort(key=lambda end: end.kind != "router")
        if (not explicit(project) and members[0].spec.medium == "ethernet" and len(members) > 1
                and members[1].kind == "router"):
            raise members[1].error("id", "同一广播域只能接入一个网关端口")
    return list(domains.values())


def _prefix(members: list[_Interface]) -> int:
    first = members[0]
    if first.spec.medium == "ppp":
        return 30
    # A deliberate host mask error (P0-05) must not extend a router's prefix.
    if first.kind == "router":
        return 24 if first.spec.bits is None else first.spec.bits
    if (first.spec.bits is not None and all(end.spec.bits == first.spec.bits for end in members)
            and any(end.spec.ip for end in members)):
        return first.spec.bits
    return 24


class _Pool:
    """Disjoint reserved ranges. Jump past wide networks without scanning hosts."""

    def __init__(self, reserved: list[IPv4Network]):
        self.used = [(int(n.network_address), int(n.broadcast_address))
                     for n in collapse_addresses(reserved)]
        self.cursor = {}

    def take(self, first: _Interface, bits: int) -> IPv4Network:
        pools = ("192.168.0.0/16", "172.16.0.0/12", "10.0.0.0/8")
        if first.spec.medium == "ppp":
            pools = pools[::-1]
        size = 1 << (32 - bits)
        for name in pools:
            pool = IPv4Network(name)
            start = self.cursor.get((name, bits), int(pool.network_address))
            while start + size - 1 <= int(pool.broadcast_address):
                last = start + size - 1
                pos = bisect_right(self.used, (last, 1 << 32))
                if pos and self.used[pos - 1][1] >= start:
                    start = (self.used[pos - 1][1] // size + 1) * size
                    continue
                self.used.insert(pos, (start, last))
                self.cursor[name, bits] = last + 1
                return IPv4Network((start, bits))
        raise first.error("ip", f"没有可自动分配的 /{bits} 私有网段")


def _networks(domains: list[list[_Interface]], reserved: set[str]) -> list[IPv4Network]:
    """Reserve every user-specified subnet before taking any automatic one."""
    networks = []
    routed = []
    for members in domains:
        first = members[0]
        anchor = next((end for end in members if end.spec.ip), None)
        if anchor is None:
            anchor = next((end for end in members if end.spec.gateway), None)
        if anchor is None:
            networks.append(None)
            continue
        network = IPv4Network((anchor.spec.ip or anchor.spec.gateway, _prefix(members)), strict=False)
        networks.append(network)
        if first.kind == "router":
            routed.append((network, anchor))

    # Separate, unconnected hosts may share a prefix. A routed prefix must
    # identify exactly one interface/domain, including point-to-point links.
    routed.sort(key=lambda pair: pair[0])
    for (previous, _), (current, anchor) in zip(routed, routed[1:]):
        if current.overlaps(previous):
            field = "ip" if anchor.spec.ip else "gateway"
            raise anchor.error(field, f"网段 {current} 与 {previous} 重叠")

    occupied = [n for n in networks if n is not None]
    occupied.extend(IPv4Network(ip) for ip in reserved)
    pool = _Pool(occupied)
    return [network or pool.take(members[0], _prefix(members))
            for members, network in zip(domains, networks, strict=True)]


def _usable(ip: IPv4Address, bits: int) -> bool:
    if bits >= 31:
        return True
    mask = (1 << (32 - bits)) - 1
    return (int(ip) & mask) not in (0, mask)


def _resolve(members: list[_Interface], network: IPv4Network, ips: set[str],
             warnings: list[str]) -> None:
    first = members[0]
    ppp = first.spec.medium == "ppp"
    router = first.spec if not ppp and first.kind == "router" else None
    # An erroneous host gateway must not consume a usable address on a remote PPP link.
    gateways = {end.spec.gateway for end in members if end.spec.gateway}
    if router is not None and router.ip is None:
        # Honour an on-link explicit next hop if the gateway has no IP yet.
        for end in members:
            hint = end.spec.gateway
            if hint and hint not in ips and IPv4Address(hint) in network and _usable(
                    IPv4Address(hint), network.prefixlen):
                router.ip = hint
                ips.add(hint)
                break

    for end in members:
        spec = end.spec
        label = f"{end.node}.{spec.id}"
        if spec.bits is None:
            spec.bits = network.prefixlen
        if spec.bits != network.prefixlen:
            warnings.append(f"{label} 的掩码 /{spec.bits} 与接入网段 {network} 不一致")
        if spec.ip is None:
            for address in network.hosts():
                ip = str(address)
                if ip not in ips and ip not in gateways and _usable(address, spec.bits):
                    spec.ip = ip
                    ips.add(ip)
                    break
            else:
                raise end.error("ip", f"网段 {network} 没有可用地址")

        address = IPv4Address(spec.ip)
        if address not in network:
            if ppp:
                raise end.error("ip", "PPP 两端必须位于同一 /30 网段")
            warnings.append(f"{label} 的地址 {address} 不在接入网段 {network}")
        elif not _usable(address, network.prefixlen) and (
                end.kind == "router" or spec.bits == network.prefixlen):
            raise end.error("ip", f"{address} 是 {network} 的网络地址或广播地址")
        if end.kind == "host":
            if spec.gateway is None and router is not None:
                spec.gateway = router.ip
            if spec.gateway is not None:
                local = IPv4Network((address, spec.bits), strict=False)
                if IPv4Address(spec.gateway) not in local:
                    warnings.append(f"{label} 的默认网关 {spec.gateway} 不在本机网段 {local}")
                elif router is None or spec.gateway != router.ip:
                    warnings.append(f"{label} 的默认网关 {spec.gateway} 与接入路由器不符")


@dataclass(slots=True)
class Topology:
    """Resolved ports and the IP endpoints in each physical address domain."""

    ports: dict[str, dict[str, Port]]
    networks: list[tuple[IPv4Network, tuple[_Key, ...]]]
    warnings: list[str]


def _configured(domains, warnings):
    """Describe only networks supplied by the author. Never borrow a peer's prefix."""
    networks = []
    for members in domains:
        groups = {}
        for end in members:
            port = end.spec
            label = f"{end.node} · {port.id}"
            if port.ip is None or port.bits is None:
                field = "IPv4 地址" if port.ip is None else "前缀长度"
                warnings.append(f"{label} 未配置 {field}，该接口不参与 IPv4 通信")
                # A lone field remains in the draft but cannot form a runtime address.
                port.ip = port.bits = None
                continue
            address = IPv4Address(port.ip)
            prefix = IPv4Network((address, port.bits), strict=False)
            if not _usable(address, port.bits):
                raise end.error("ip", f"{label} 的地址是网络地址或广播地址")
            if port.gateway and IPv4Address(port.gateway) not in prefix:
                warnings.append(f"{label} 的默认网关 {port.gateway} 不在本机网段 {prefix}")
            groups.setdefault(prefix, []).append((end.node, port.id))
        networks.extend((prefix, tuple(ends)) for prefix, ends in groups.items())
    return networks


def resolve(project: dict) -> Topology:
    """Allocate addresses once, without loading programs or changing the draft."""
    model = validate_project(project)
    # The validator materializes private PortSpec objects. Preserve original
    # JSON indices for diagnostics even though allocation always follows IDs.
    ports = dict(sorted(
        ((node.id, spec.id), _Interface(node.id, node.type, spec, f"/nodes/{i}/ports/{j}"))
        for i, node in enumerate(model.nodes) for j, spec in enumerate(node.ports)
    ))
    domains = _domains(model, ports)
    ips = {p.spec.ip for p in ports.values() if p.spec.ip}
    warnings = []
    if explicit(model):
        networks = _configured(domains, warnings)
    else:
        networks = []
        for members, network in zip(domains, _networks(domains, ips), strict=True):
            _resolve(members, network, ips, warnings)
            networks.append((network, tuple((p.node, p.spec.id) for p in members)))

    macs = {p.spec.mac.lower() for p in ports.values() if p.spec.mac}
    automatic = ("02:" + n.to_bytes(5).hex(":") for n in count(1))
    result = {node: {} for node in sorted(n.id for n in model.nodes)}
    for (node, name), end in ports.items():
        spec = end.spec
        if end.kind != "switch" and spec.medium == "ethernet" and spec.mac is None:
            spec.mac = next(mac for mac in automatic if mac not in macs)
        result[node][name] = Port(name, spec.medium, end.up, spec.mac, spec.ip,
                                  spec.bits, spec.gateway, spec.mtu)
    return Topology(result, networks, warnings)


def assemble(project: dict) -> tuple[dict[str, dict[str, Port]], list[str]]:
    """Return fresh ID-ordered ports and warnings for a simulation."""
    topology = resolve(project)
    return topology.ports, topology.warnings
