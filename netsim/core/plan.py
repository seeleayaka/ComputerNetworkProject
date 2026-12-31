"""Read-only, source-free wiring and timing checks for any v1 project."""
from dataclasses import asdict

from netsim.wire.library import effective_bindings

from .topology import resolve

UNMATCHED_DROP = "dropOnce 未命中指定出口的实际分片，本轮未注入丢片"


class Carrier:
    """A cable carries traffic only when it and both local ports are enabled."""

    def __init__(self, project):
        self.ends = {link["id"]: tuple((end["nodeId"], end["portId"]) for end in (link["a"], link["b"]))
                     for link in project["links"]}
        self.cables = {end: key for key, pair in self.ends.items() for end in pair}
        self.up = {link["id"]: link["up"] for link in project["links"]}
        self.disabled = set()

    def apply(self, item):
        if item.get("kind") == "port":
            endpoint = item["nodeId"], item["portId"]
            key = self.cables[endpoint]
            if item["up"]:
                self.disabled.discard(endpoint)
            else:
                self.disabled.add(endpoint)
        else:
            key = item["linkId"]
            self.up[key] = item["up"]
        return key, self.up[key] and self.disabled.isdisjoint(self.ends[key])


def transmissions(project):
    """Yield the same ordering used by the virtual application scheduler."""
    requests = [
        (flow["startMs"] + i * flow["intervalMs"], flow["id"], i + 1, flow)
        for flow in project["flows"] if not flow.get("when") for i in range(flow["count"])
    ]
    for when, _, ordinal, flow in sorted(requests):
        yield when, flow, ordinal


def observation_ms(project):
    if project.get("lab"):
        return project["lab"]["endMs"]
    last = max([0] + [action["tMs"] for action in project["actions"]]
               + [when for when, _, _ in transmissions(project)])
    return last + max(2500, project["settings"]["periodMs"] + 500)


def transitions(project):
    """Include effective changes only, in physical time then project order."""
    states = {s["id"]: (s["up"], 0) for s in project["links"]}
    carrier = Carrier(project)
    commands = (project.get("runtime") or {}).get("controls", [])
    items = project["actions"] + [item for item in commands if item["kind"] == "port"]
    for change in sorted((a for a in items if not a.get("when")), key=lambda a: a["tMs"]):
        key, actual = carrier.apply(change)
        up, epoch = states[key]
        if actual != up:
            states[key] = actual, epoch + 1
            yield dict(linkId=key, tMs=change["tMs"], up=actual, epoch=epoch + 1)


def initial_links(project):
    """Physical line state immediately before the first action at t=0."""
    states = {s["id"]: dict(up=s["up"], epoch=0) for s in project["links"]}
    for change in transitions(project):
        if change["tMs"] >= 0:
            break
        states[change["linkId"]] = dict(up=change["up"], epoch=change["epoch"])
    return states


def plan(project: dict) -> dict:
    """Inspect scheduled input. No routes, deliveries or protocol state are inferred."""
    topology = resolve(project)
    start = initial_links(project)
    cables = {}
    connected = {}
    for link in sorted(project["links"], key=lambda s: s["id"]):
        key = link["id"]
        cables[key] = dict(
            a=dict(link["a"]), b=dict(link["b"]), rateKbps=link["rateKbps"],
            delayMs=link["delayMs"], configuredUp=link["up"], initial=start[key],
        )
        for side in ("a", "b"):
            end = link[side]
            connected[end["nodeId"], end["portId"]] = key

    nodes = {}
    for node in sorted(project["nodes"], key=lambda n: n["id"]):
        key = node["id"]
        ports = {}
        for name, port in topology.ports[key].items():
            link = connected.get((key, name))
            resolved = asdict(port)
            del resolved["id"]
            resolved["linkId"] = link
            resolved["up"] = link is not None and start[link]["up"]
            ports[name] = resolved
        nodes[key] = dict(type=node["type"], ports=ports, bindings=effective_bindings(project, node))

    domains = []
    for prefix, members in topology.networks:
        node, port = members[0]
        domains.append(dict(
            prefix=str(prefix), medium=topology.ports[node][port].medium,
            interfaces=[dict(nodeId=n, portId=p) for n, p in members],
        ))
    packets = [dict(packetId=index, tMs=t, flowId=flow["id"], ordinal=ordinal,
                    source=flow["source"], target=flow["target"], ipBytes=flow["ipBytes"],
                    ttl=flow["ttl"], df=flow["df"],
                    **{key: flow[key] for key in ("sourcePortId", "targetPortId", "dstMac") if flow.get(key)},
                    **({"traffic": dict(flow["traffic"])} if flow.get("traffic") else {}))
               for index, (t, flow, ordinal) in enumerate(transmissions(project), 1)]
    return dict(nodes=nodes, links=cables, networks=domains, packets=packets,
                startMs=-project["settings"]["warmupMs"], minEndMs=observation_ms(project),
                changes=list(transitions(project)), warnings=topology.warnings)
