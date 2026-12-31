"""Read-only, source-free wiring and timing checks for any v1 project."""
from dataclasses import asdict

from netsim.wire.library import effective_bindings

from .topology import resolve

UNMATCHED_DROP = "dropOnce 未命中指定出口的实际分片，本轮未注入丢片"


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
    for change in sorted((a for a in project["actions"] if not a.get("when")), key=lambda a: a["tMs"]):
        key = change["linkId"]
        up, epoch = states[key]
        if change["up"] != up:
            states[key] = change["up"], epoch + 1
            yield dict(change, epoch=epoch + 1)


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
                    **({"traffic": dict(flow["traffic"])} if flow.get("traffic") else {}))
               for index, (t, flow, ordinal) in enumerate(transmissions(project), 1)]
    return dict(nodes=nodes, links=cables, networks=domains, packets=packets,
                startMs=-project["settings"]["warmupMs"], minEndMs=observation_ms(project),
                changes=list(transitions(project)), warnings=topology.warnings)
